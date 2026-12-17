import { ApiError, SenlyError } from "@senly/errors";
import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import { type AdapterOperations, getAdapterOperations } from "@/core/db/hooks";
import { UUID_RE } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import type { DbReportingValue } from "@/core/types/db/schema/db";

export const REPORTING_RESOURCES = [
	"invoice",
	"credit_note",
	"payment_intent",
	"refund",
	"payout",
] as const;

export type ReportingResource = (typeof REPORTING_RESOURCES)[number];

export interface ReportingValueInput {
	currency: string;
	amount: number;
	rate: string;
	source: string;
	date: string;
}

export interface ReportingValue {
	currency: string;
	amount: number;
	rate: string;
	source: string;
	date: string;
}

const ISO_4217_CODE_RE = /^[A-Z]{3}$/;
const ISO_4217_CODES: ReadonlySet<string> = new Set(
	Intl.supportedValuesOf("currency"),
);
const DECIMAL_RATE_RE = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const NON_ZERO_DIGIT_RE = /[1-9]/;

const reportingResourceSchema = z.enum(REPORTING_RESOURCES);

const reportingObjectIdSchema = z.string().min(1, "must be a non-empty string");

export const reportingValueInputSchema = z.object({
	currency: z
		.string()
		.refine(
			(value) => ISO_4217_CODE_RE.test(value) && ISO_4217_CODES.has(value),
			{ message: "must be a valid ISO 4217 currency code" },
		),
	amount: z
		.number()
		.refine(Number.isSafeInteger, { message: "must be a safe integer" }),
	rate: z
		.string()
		.max(64, "must be at most 64 characters")
		.refine(
			(value) => DECIMAL_RATE_RE.test(value) && NON_ZERO_DIGIT_RE.test(value),
			{ message: "must be a positive decimal string" },
		),
	source: z
		.string()
		.trim()
		.min(1, "must be a non-empty string")
		.max(255, "must be at most 255 characters")
		.refine((value) => !value.includes("\0"), {
			message: "must not contain null bytes",
		}),
	date: z
		.union([z.iso.date(), z.iso.datetime({ offset: true })])
		.refine((value) => value.length <= 64, {
			message: "must be at most 64 characters",
		}),
});

const RESOURCE_TARGETS = {
	invoice: {
		prefix: "in",
		label: "invoice",
		notFoundCode: "INVOICE_NOT_FOUND",
	},
	credit_note: {
		prefix: "cn",
		label: "credit note",
		notFoundCode: "CREDIT_NOTE_NOT_FOUND",
	},
	payment_intent: {
		prefix: "pi",
		label: "payment intent",
		notFoundCode: "PAYMENT_INTENT_NOT_FOUND",
	},
	refund: {
		prefix: "ref",
		label: "refund",
		notFoundCode: "REFUND_NOT_FOUND",
	},
	payout: {
		prefix: "po",
		label: "payout",
		notFoundCode: "PAYOUT_NOT_FOUND",
	},
} as const;

const toReportingValue = (row: DbReportingValue): ReportingValue => ({
	currency: row.currency,
	amount: row.amount,
	rate: row.rate,
	source: row.source,
	date: row.date,
});

const parseResource = (resource: ReportingResource): ReportingResource => {
	const parsed = reportingResourceSchema.safeParse(resource);
	if (!parsed.success) {
		throw new ApiError(
			`Invalid reporting resource '${String(resource)}'; expected one of ${REPORTING_RESOURCES.join(", ")}.`,
			"VALIDATION_ERROR",
			400,
		);
	}
	return parsed.data;
};

const parseObjectId = (resource: ReportingResource, id: string): string => {
	const parsed = reportingObjectIdSchema.safeParse(id);
	const target = RESOURCE_TARGETS[resource];
	if (!parsed.success) {
		throw new ApiError(
			`Invalid ${target.label} id for reporting value.`,
			"VALIDATION_ERROR",
			400,
		);
	}
	const value = parsed.data;
	if (value.includes("_")) {
		const expectedPrefix = `${target.prefix}_`;
		if (!value.startsWith(expectedPrefix)) {
			throw new ApiError(
				`Invalid ${target.label} id '${value}'; expected prefix '${expectedPrefix}'.`,
				"VALIDATION_ERROR",
				400,
			);
		}
		const stripped = value.slice(expectedPrefix.length);
		if (!UUID_RE.test(stripped)) {
			throw new ApiError(
				`Invalid ${target.label} id '${value}'.`,
				"VALIDATION_ERROR",
				400,
			);
		}
		return stripped.toLowerCase();
	}
	if (!UUID_RE.test(value)) {
		throw new ApiError(
			`Invalid ${target.label} id '${value}'.`,
			"VALIDATION_ERROR",
			400,
		);
	}
	return value.toLowerCase();
};

export const parseReportingValue = (
	input: ReportingValueInput,
	contextLabel?: string,
): ReportingValue => {
	const parsed = reportingValueInputSchema.safeParse(input);
	if (!parsed.success) {
		const issues = parsed.error.issues
			.map((issue) => `${issue.path.join(".") || "value"} ${issue.message}`)
			.join("; ");
		throw new ApiError(
			contextLabel
				? `Invalid reporting value for ${contextLabel}: ${issues}`
				: `Invalid reporting value: ${issues}`,
			"VALIDATION_ERROR",
			400,
		);
	}
	return parsed.data;
};

const targetObjectExists = async (
	ops: AdapterOperations,
	resource: ReportingResource,
	objectId: string,
): Promise<boolean> => {
	const where = [{ field: "id", value: objectId }];
	switch (resource) {
		case "invoice":
			return (await ops.findOne("invoices", where)) !== null;
		case "credit_note":
			return (await ops.findOne("credit_notes", where)) !== null;
		case "payment_intent":
			return (await ops.findOne("payment_intents", where)) !== null;
		case "refund":
			return (await ops.findOne("refunds", where)) !== null;
		case "payout":
			return (await ops.findOne("payouts", where)) !== null;
	}
};

export const setReportingValue = async (
	ctx: Pick<PaymentContext, "adapter">,
	resource: ReportingResource,
	id: string,
	input: ReportingValueInput,
): Promise<ReportingValue> => {
	const validResource = parseResource(resource);
	const objectId = parseObjectId(validResource, id);
	const target = RESOURCE_TARGETS[validResource];
	const parsed = parseReportingValue(input, `${target.label} '${id}'`);
	const ops = getAdapterOperations(ctx.adapter);
	const where = [
		{ field: "object_type", value: validResource },
		{ field: "object_id", value: objectId },
	];

	return runWithTransaction(
		ctx.adapter,
		async () => {
			if (!(await targetObjectExists(ops, validResource, objectId))) {
				throw new ApiError(
					`No ${target.label} found with id: '${id}'`,
					target.notFoundCode,
					404,
				);
			}

			const lockRow = async () => {
				const [row] = await ops.findMany("reporting_values", where, {
					limit: 1,
					lock: "update",
				});
				return row ?? null;
			};

			for (let attempt = 0; attempt < 3; attempt += 1) {
				const existing = await ops.findOne("reporting_values", where);
				if (existing) {
					const locked = await lockRow();
					if (!locked) continue;
					const updated = await ops.update("reporting_values", where, {
						...parsed,
						updated_at: now(),
					});
					if (!updated) {
						throw new SenlyError(
							`Reporting value for ${target.label} '${id}' disappeared while locked.`,
						);
					}
					return toReportingValue(updated);
				}

				try {
					const timestamp = now();
					const created = await runWithTransaction(
						ctx.adapter,
						() =>
							ops.create("reporting_values", {
								object_type: validResource,
								object_id: objectId,
								...parsed,
								created_at: timestamp,
								updated_at: timestamp,
							}),
						{ nested: "savepoint" },
					);
					return toReportingValue(created);
				} catch (error) {
					if (!isUniqueConstraintViolation(error)) throw error;
					const raced = await lockRow();
					if (!raced) continue;
					const updated = await ops.update("reporting_values", where, {
						...parsed,
						updated_at: now(),
					});
					if (!updated) {
						throw new SenlyError(
							`Reporting value for ${target.label} '${id}' disappeared after conflict.`,
						);
					}
					return toReportingValue(updated);
				}
			}

			throw new SenlyError(
				`Could not store reporting value for ${target.label} '${id}' after concurrent modification.`,
			);
		},
		{ requireTransaction: true },
	);
};

export const findReportingValue = async (
	adapter: DBAdapter | DBTransactionAdapter,
	resource: ReportingResource,
	id: string,
): Promise<ReportingValue | null> => {
	const validResource = parseResource(resource);
	const objectId = parseObjectId(validResource, id);
	const row = await getAdapterOperations(adapter).findOne("reporting_values", [
		{ field: "object_type", value: validResource },
		{ field: "object_id", value: objectId },
	]);
	return row ? toReportingValue(row) : null;
};

export const findReportingValues = async (
	adapter: DBAdapter | DBTransactionAdapter,
	resource: ReportingResource,
	ids: readonly string[],
): Promise<Map<string, ReportingValue>> => {
	const validResource = parseResource(resource);
	const result = new Map<string, ReportingValue>();
	if (ids.length === 0) return result;
	const objectIds = ids.map((id) => parseObjectId(validResource, id));
	const rows = await getAdapterOperations(adapter).findMany(
		"reporting_values",
		[
			{ field: "object_type", value: validResource },
			{ field: "object_id", value: objectIds, operator: "in" },
		],
		{ limit: objectIds.length },
	);
	for (const row of rows) {
		result.set(row.object_id, toReportingValue(row));
	}
	return result;
};

export const deleteReportingValue = async (
	adapter: DBAdapter | DBTransactionAdapter,
	resource: ReportingResource,
	id: string,
): Promise<boolean> => {
	const validResource = parseResource(resource);
	const objectId = parseObjectId(validResource, id);
	const target = RESOURCE_TARGETS[validResource];
	const ops = getAdapterOperations(adapter);
	const execute = async () => {
		if (!(await targetObjectExists(ops, validResource, objectId))) {
			throw new ApiError(
				`No ${target.label} found with id: '${id}'`,
				target.notFoundCode,
				404,
			);
		}
		const deleted = await ops.removeMany("reporting_values", [
			{ field: "object_type", value: validResource },
			{ field: "object_id", value: objectId },
		]);
		return deleted > 0;
	};
	return "transaction" in adapter
		? runWithTransaction(adapter, execute, { requireTransaction: true })
		: execute();
};
