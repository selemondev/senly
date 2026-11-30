import { createHash } from "node:crypto";

import { ApiError } from "@senly/errors";
import {
	PROVIDER_CALLBACK_OUTCOME_EVENTS,
	providerCallbackOutcomeLifecycle,
	type SettledProviderCallbackOutcome,
} from "@senly/machines";
import { type Currency, ProviderCallbackOutcome } from "@senly/shared";
import { APIError } from "better-call";
import type { Queue } from "bullmq";
import * as z from "zod";

import { createPersistenceApiError } from "@/core/api/error-response";
import { realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import type { InboundRequest } from "@/core/payments/contract";
import type {
	InternalAdapter,
	PaymentContext,
	ProviderCallbackInsert,
	ProviderCallbackPatch,
} from "@/core/types/context";

export type CallbackLogContext = {
	internalAdapter: Pick<
		InternalAdapter,
		"createProviderCallback" | "updateProviderCallback"
	>;
	logger?: Pick<PaymentContext["logger"], "warn">;
};

type ReceiptLookupContext = {
	internalAdapter: Pick<
		InternalAdapter,
		"findPaymentReceiptByProviderTransactionId"
	>;
	logger?: Pick<PaymentContext["logger"], "warn">;
};

export type CallbackLog = { id: string | null; startedAt: number };

export type CallbackLogOutcome = {
	outcome: ProviderCallbackOutcome;
	outcome_code?: string | null;
	kind?: string;
	provider_code?: string | number | null;
	provider_reference?: string | null;
	receipt_number?: string | null;
	amount?: number | null;
	payment_intent_id?: string | null;
	refund_id?: string | null;
	payment_receipt_id?: string | null;
	provider_event_record_id?: string | null;
};

export type SettledCallbackLogOutcome = CallbackLogOutcome & {
	outcome: SettledProviderCallbackOutcome;
};

export type StoredCallbackBody = Pick<
	ProviderCallbackInsert,
	"body" | "body_sha256" | "body_truncated"
>;

export type CallbackLogClose = CallbackLogOutcome & {
	http_status: number;
	response_body?: unknown;
	dropBody?: boolean;
	storedBody?: StoredCallbackBody;
};

// SAFETY: the entries are built from PROVIDER_CALLBACK_OUTCOME_EVENTS, which has one key per settled outcome.
const SETTLE_SOURCES = Object.fromEntries(
	Object.entries(PROVIDER_CALLBACK_OUTCOME_EVENTS).map(([outcome, event]) => [
		outcome,
		providerCallbackOutcomeLifecycle.sources(event),
	]),
) as Record<SettledProviderCallbackOutcome, ProviderCallbackOutcome[]>;

const MAX_STORED_BODY_BYTES = 65_536;
const MAX_HEADER_VALUE_LENGTH = 512;
const STORED_HEADERS = ["content-type", "content-length", "user-agent"];
const utf8 = new TextEncoder();

// STRUCTURAL: the adapter hands back its own redacted view of whatever the provider posted.
export const storedCallbackBody = (redacted: unknown): StoredCallbackBody => {
	const serialized = JSON.stringify(redacted) ?? "null";
	const storable = redacted instanceof Object;
	const truncated = utf8.encode(serialized).byteLength > MAX_STORED_BODY_BYTES;
	return {
		body: storable && !truncated ? redacted : null,
		body_sha256: createHash("sha256").update(serialized).digest("hex"),
		body_truncated: truncated,
	};
};

const storedHeaders = (headers: Readonly<Record<string, string>>) =>
	Object.fromEntries(
		STORED_HEADERS.flatMap((name) => {
			const value = headers[name];
			return value ? [[name, value.slice(0, MAX_HEADER_VALUE_LENGTH)]] : [];
		}),
	);

// STRUCTURAL: a catch clause hands over whatever the database call threw.
const warnLogFailure = (
	context: { logger?: Pick<PaymentContext["logger"], "warn"> },
	operation: string,
	cause: unknown,
	providerCallbackId?: string | null,
) => {
	context.logger?.warn("Provider callback log write failed", {
		details: {
			operation,
			providerCallbackId: providerCallbackId ?? null,
		},
		error: {
			name: cause instanceof Error ? cause.name : "Error",
			code: cause instanceof ApiError ? cause.errorCode : null,
		},
	});
};

const capped = (value: string | null | undefined, length: number) =>
	value === undefined
		? undefined
		: value === null
			? null
			: value.slice(0, length);

const physicalId = (id: string | null | undefined) =>
	id === undefined ? undefined : id === null ? null : stripPrefix(id);

const minorUnits = (amount: number | null | undefined) =>
	amount === undefined
		? undefined
		: amount !== null && Number.isFinite(amount)
			? Math.round(amount)
			: null;

const outcomePatch = (fields: CallbackLogOutcome): ProviderCallbackPatch => {
	const settled = fields.outcome !== ProviderCallbackOutcome.RECEIVED;
	const patch: ProviderCallbackPatch = {
		outcome: settled ? fields.outcome : undefined,
		kind: fields.kind,
		outcome_code: capped(fields.outcome_code, 100),
		provider_code:
			fields.provider_code === undefined
				? undefined
				: fields.provider_code === null
					? null
					: String(fields.provider_code).slice(0, 20),
		provider_reference: capped(fields.provider_reference, 255),
		receipt_number: capped(fields.receipt_number, 64),
		amount: minorUnits(fields.amount),
		payment_intent_id: physicalId(fields.payment_intent_id),
		refund_id: physicalId(fields.refund_id),
		payment_receipt_id: physicalId(fields.payment_receipt_id),
		provider_event_record_id: physicalId(fields.provider_event_record_id),
		processed_at: settled ? realClock.now() : undefined,
	};
	// SAFETY: dropping undefined entries keeps every remaining key and value of the patch type.
	return Object.fromEntries(
		Object.entries(patch).filter(([, value]) => value !== undefined),
	) as ProviderCallbackPatch;
};

const insertCallbackRow = async (
	context: CallbackLogContext,
	input: ProviderCallbackInsert,
): Promise<string | null> => {
	try {
		const { id } = await context.internalAdapter.createProviderCallback(input);
		return id;
	} catch (error) {
		warnLogFailure(context, "provider_callback.create", error);
		return null;
	}
};

export const openCallbackLog = async (
	context: CallbackLogContext,
	input: {
		provider: string;
		path: string;
		currency: Currency;
		kind: string;
		request: InboundRequest;
	},
): Promise<CallbackLog> => {
	const startedAt = realClock.now().getTime();
	const id = await insertCallbackRow(context, {
		provider: input.provider,
		route: input.path.slice(0, 255),
		kind: input.kind,
		currency: input.currency,
		source_ip: input.request.sourceIp?.slice(0, 64) ?? null,
		headers: storedHeaders(input.request.headers),
		token_present: "t" in input.request.query,
		body: null,
		body_bytes: input.request.body.byteLength,
		body_sha256: null,
		body_truncated: false,
	});
	return { id, startedAt };
};

export const storeCallbackBody = async (
	context: CallbackLogContext,
	log: CallbackLog,
	body: StoredCallbackBody,
): Promise<void> => {
	if (!log.id) return;
	try {
		await context.internalAdapter.updateProviderCallback(log.id, body);
	} catch (error) {
		warnLogFailure(context, "provider_callback.body", error, log.id);
	}
};

export const closeCallbackLog = async (
	context: CallbackLogContext,
	log: CallbackLog | null,
	close: CallbackLogClose,
): Promise<void> => {
	if (!log?.id) return;
	try {
		const { http_status, response_body, dropBody, storedBody, ...fields } =
			close;
		const response: ProviderCallbackPatch = {
			http_status,
			response_body: response_body ?? null,
			duration_ms: Math.max(0, realClock.now().getTime() - log.startedAt),
			...storedBody,
		};
		if (dropBody) {
			response.body = null;
			response.body_sha256 = null;
			response.body_truncated = false;
		}
		const patch = { ...outcomePatch(fields), ...response };
		if (fields.outcome === ProviderCallbackOutcome.RECEIVED) {
			await context.internalAdapter.updateProviderCallback(log.id, patch);
			return;
		}
		const settled = await context.internalAdapter.updateProviderCallback(
			log.id,
			patch,
			{ fromOutcomes: SETTLE_SOURCES[fields.outcome] },
		);
		if (!settled) {
			await context.internalAdapter.updateProviderCallback(log.id, response);
		}
	} catch (error) {
		warnLogFailure(context, "provider_callback.close", error, log.id);
	}
};

export const recordCallbackOutcome = async (
	context: CallbackLogContext,
	providerCallbackId: string | null | undefined,
	outcome: SettledCallbackLogOutcome,
): Promise<void> => {
	if (!providerCallbackId) return;
	try {
		await context.internalAdapter.updateProviderCallback(
			stripPrefix(providerCallbackId),
			outcomePatch(outcome),
			{ fromOutcomes: SETTLE_SOURCES[outcome.outcome] },
		);
	} catch (error) {
		warnLogFailure(
			context,
			"provider_callback.record",
			error,
			providerCallbackId,
		);
	}
};

export const recordCallbackCandidate = async (
	context: CallbackLogContext,
	providerCallbackId: string | null | undefined,
	fields: Omit<CallbackLogOutcome, "outcome">,
): Promise<void> => {
	if (!providerCallbackId) return;
	try {
		await context.internalAdapter.updateProviderCallback(
			stripPrefix(providerCallbackId),
			outcomePatch({ ...fields, outcome: ProviderCallbackOutcome.RECEIVED }),
			{ fromOutcomes: [ProviderCallbackOutcome.RECEIVED] },
		);
	} catch (error) {
		warnLogFailure(
			context,
			"provider_callback.candidate",
			error,
			providerCallbackId,
		);
	}
};

const queuedCallbackSchema = z.object({
	data: z.object({ provider_callback_id: z.string().optional() }),
});

export const recordRepeatedDelivery = async (
	context: CallbackLogContext,
	queue: Pick<Queue, "getJob">,
	jobId: string | undefined,
	providerCallbackId: string | null | undefined,
): Promise<void> => {
	if (!providerCallbackId || !jobId) return;
	try {
		const stored = await queue.getJob(jobId);
		if (!stored) return;
		const parsed = queuedCallbackSchema.safeParse(stored.data);
		if (
			parsed.success &&
			parsed.data.data.provider_callback_id === providerCallbackId
		) {
			return;
		}
		await recordCallbackOutcome(context, providerCallbackId, {
			outcome: ProviderCallbackOutcome.DUPLICATE,
		});
	} catch (error) {
		warnLogFailure(
			context,
			"provider_callback.repeat",
			error,
			providerCallbackId,
		);
	}
};

// STRUCTURAL: anything a callback step throws is closed onto the row.
export const callbackErrorClose = (thrown: unknown): CallbackLogClose => {
	const cause =
		thrown instanceof ApiError
			? thrown
			: (createPersistenceApiError(thrown) ?? thrown);
	if (cause instanceof APIError) {
		return {
			outcome: ProviderCallbackOutcome.FAILED,
			outcome_code: String(cause.body?.code ?? cause.status),
			http_status: cause.statusCode,
		};
	}
	if (!(cause instanceof ApiError)) {
		return {
			outcome: ProviderCallbackOutcome.FAILED,
			outcome_code: "internal_error",
			http_status: 500,
		};
	}
	const status = Number(cause.statusCode);
	return {
		outcome:
			status === 403
				? ProviderCallbackOutcome.REFUSED
				: ProviderCallbackOutcome.FAILED,
		outcome_code: cause.errorCode,
		http_status: Number.isFinite(status) ? status : 500,
		dropBody: status === 403,
	};
};

export const receiptLinks = async (
	context: ReceiptLookupContext,
	provider: string,
	network: string,
	receipt: string,
): Promise<
	Pick<CallbackLogOutcome, "payment_receipt_id" | "payment_intent_id">
> => {
	try {
		const found =
			await context.internalAdapter.findPaymentReceiptByProviderTransactionId(
				provider,
				network,
				receipt,
			);
		return found
			? {
					payment_receipt_id: found.id,
					payment_intent_id: found.payment_intent_id,
				}
			: {};
	} catch (error) {
		warnLogFailure(context, "provider_callback.receipt_lookup", error);
		return {};
	}
};

export const recordPulledCallback = async (
	context: CallbackLogContext & ReceiptLookupContext,
	input: {
		provider: string;
		network: string;
		kind: string;
		redactedBody: Record<string, string | number | null>;
		receipt: string;
		amount: number;
		currency: Currency;
		outcome: SettledProviderCallbackOutcome;
		provider_event_record_id?: string | null;
	},
): Promise<void> => {
	const raw = JSON.stringify(input.redactedBody);
	const id = await insertCallbackRow(context, {
		provider: input.provider,
		route: "pull",
		kind: input.kind,
		source_ip: null,
		headers: {},
		token_present: false,
		body_bytes: utf8.encode(raw).byteLength,
		...storedCallbackBody(input.redactedBody),
		provider_reference: capped(input.receipt, 255),
		amount: minorUnits(input.amount),
		currency: input.currency,
	});
	if (!id) return;
	await recordCallbackOutcome(context, id, {
		outcome: input.outcome,
		receipt_number: input.receipt,
		provider_event_record_id: input.provider_event_record_id,
		...(await receiptLinks(
			context,
			input.provider,
			input.network,
			input.receipt,
		)),
	});
};
