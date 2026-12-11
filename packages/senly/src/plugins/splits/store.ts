import { ApiError, SenlyError } from "@senly/errors";
import {
	Currency,
	DEFAULT_CURRENCY,
	isCurrency,
	type Money,
} from "@senly/shared";
import { uuidv7 } from "uuidv7";
import * as z from "zod";

import { getCurrentAdapter, runInSavepoint } from "@/core/context";
import {
	isUniqueConstraintViolation,
	violatesConstraint,
} from "@/core/idempotency";
import { tryNormalizePhoneNumber } from "@/core/payments/receipt-payer-phone";
import type {
	DBAdapter,
	DBTransactionAdapter,
	Where,
} from "@/core/types/db/adapter";
import { type Metadata, metadataSchema } from "@/core/utils/metadata";

import { splitsErrors } from "./errors";
import { validateRuleShares } from "./math";
import type {
	SplitCalculationBase,
	SplitCurrency,
	SplitDestination,
	SplitLedgerEntry,
	SplitLedgerEntryKind,
	SplitPayout,
	SplitPayoutMode,
	SplitPayoutStatus,
	SplitRecipient,
	SplitRecipientStatus,
	SplitRefundPolicy,
	SplitRule,
	SplitRuleScope,
	SplitShareInput,
} from "./types";

export type SplitIdPrefix = "spr" | "spru" | "sple" | "sppo";

export interface StoredSplitLedgerEntry extends SplitLedgerEntry {
	idempotencyKey: string;
	refundPolicy: SplitRefundPolicy | null;
}

export interface StoredSplitPayout extends SplitPayout {
	explicitAmount?: boolean | null;
	providerOriginatorConversationId: string | null;
	providerConversationId: string | null;
	idempotencyKey: string;
}

export interface SplitCursor {
	createdAt: string;
	id: string;
}

interface SplitRuleScopeParts {
	scopeType: SplitRuleScope["type"];
	scopeId: string | null;
}

interface RecipientUpdateRow {
	name?: string;
	destination_type?: SplitDestination["type"];
	destination_phone?: string;
	mode?: SplitPayoutMode;
	minimum_payout_json?: readonly Money<SplitCurrency>[];
	payout_fee_json?: readonly Money<SplitCurrency>[];
	metadata_json?: Metadata;
	updated_at: Date;
}

interface SplitPayoutUpdateRow {
	status?: SplitPayoutStatus;
	provider_originator_conversation_id?: string | null;
	provider_conversation_id?: string | null;
	provider_transaction_id?: string | null;
	failure_code?: string | null;
	retryable?: boolean;
	completed_at?: Date | null;
}

export interface PaginatedResult<T> {
	data: T[];
	nextCursor: string | null;
}

export interface CreateRecipientInput {
	name: string;
	externalId?: string | null;
	destination: SplitDestination;
	mode?: SplitPayoutMode;
	minimumPayout?: readonly Money<SplitCurrency>[];
	payoutFee?: readonly Money<SplitCurrency>[];
	metadata?: Metadata;
}

export interface ListRecipientsInput {
	status?: SplitRecipientStatus;
	externalId?: string;
	limit?: number;
	cursor?: string;
}

export interface UpdateRecipientInput {
	recipientId: string;
	name?: string;
	destination?: SplitDestination;
	mode?: SplitPayoutMode;
	minimumPayout?: readonly Money<SplitCurrency>[];
	payoutFee?: readonly Money<SplitCurrency>[];
	metadata?: Metadata;
}

export interface CreateRuleInput {
	scope: SplitRuleScope;
	currency: SplitCurrency;
	shares: readonly SplitShareInput[];
	base?: SplitCalculationBase;
	refundPolicy?: SplitRefundPolicy;
	releaseDelayHours?: number;
}

export interface ListRulesInput {
	scopeType?: SplitRuleScope["type"];
	active?: boolean;
	limit?: number;
	cursor?: string;
}

export interface AppendLedgerEntryInput {
	recipientId: string;
	currency: SplitCurrency;
	kind: SplitLedgerEntryKind;
	amount: number;
	ruleId?: string | null;
	refundPolicy?: SplitRefundPolicy | null;
	paymentIntentId?: string | null;
	lineItemId?: string | null;
	refundId?: string | null;
	splitPayoutId?: string | null;
	availableAt?: Date | string | null;
	idempotencyKey: string;
	createdAt?: Date | string;
}

export interface FindLedgerEntriesByRecipientInput {
	recipientId: string;
	currency?: SplitCurrency;
	limit?: number;
	cursor?: string;
}

export interface FindUnreleasedCreditsDueInput {
	asOf?: Date | string;
	includeFuture?: boolean;
	recipientId?: string;
	paymentIntentId?: string;
	limit?: number;
}

export interface CreateSplitPayoutInput {
	explicitAmount?: boolean;
	recipientId: string;
	currency: SplitCurrency;
	grossAmount: number;
	feeAmount?: number;
	netAmount: number;
	status?: SplitPayoutStatus;
	providerOriginatorConversationId?: string | null;
	providerConversationId?: string | null;
	providerTransactionId?: string | null;
	retriedFromId?: string | null;
	failureCode?: string | null;
	retryable?: boolean;
	idempotencyKey: string;
	createdAt?: Date | string;
	completedAt?: Date | string | null;
}

export interface FindSplitPayoutByConversationInput {
	originatorConversationId?: string | null;
	conversationId?: string | null;
}

export interface ListSplitPayoutsInput {
	recipientId?: string;
	status?: SplitPayoutStatus;
	currency?: SplitCurrency;
	limit?: number;
	cursor?: string;
}

export interface UpdateSplitPayoutInput {
	splitPayoutId: string;
	status?: SplitPayoutStatus;
	providerOriginatorConversationId?: string | null;
	providerConversationId?: string | null;
	providerTransactionId?: string | null;
	failureCode?: string | null;
	retryable?: boolean;
	completedAt?: Date | string | null;
}

export interface SumRecentPayoutGrossAmountInput {
	recipientId: string;
	currency: SplitCurrency;
	now?: Date;
}

type AdapterModel = Parameters<DBAdapter["findOne"]>[0]["model"];

// SAFETY: `split_recipients` is registered by this plugin's schema and is not in core `ModelMap`.
const RECIPIENTS_MODEL = "split_recipients" as AdapterModel;
// SAFETY: `split_rules` is registered by this plugin's schema and is not in core `ModelMap`.
const RULES_MODEL = "split_rules" as AdapterModel;
// SAFETY: `split_ledger_entries` is registered by this plugin's schema and is not in core `ModelMap`.
const LEDGER_MODEL = "split_ledger_entries" as AdapterModel;
// SAFETY: `split_payouts` is registered by this plugin's schema and is not in core `ModelMap`.
const PAYOUTS_MODEL = "split_payouts" as AdapterModel;

const RULE_ACTIVE_SCOPE_CONSTRAINT = "split_rules_active_scope_key_unique";
const LEDGER_IDEMPOTENCY_CONSTRAINT =
	"split_ledger_entries_idempotency_key_unique";

const DEFAULT_MINIMUM_PAYOUT_MINOR_UNITS = 1000;
const DEFAULT_LIST_LIMIT = 25;
const MAX_LIST_LIMIT = 100;
const UNRELEASED_SCAN_BATCH = 200;
const FULL_DRAIN_BATCH = 100;
const ROLLING_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;
const RELEASE_KEY_PREFIX = "release:";
const DAILY_LIMIT_PAYOUT_STATUSES = [
	"pending",
	"processing",
	"succeeded",
] as const;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

const currencySchema = z.enum(Currency);
const statusSchema = z.enum(["active", "paused"]);
const destinationTypeSchema = z.enum(["mobile_money"]);
const modeSchema = z.enum(["instant", "manual"]);
const baseSchema = z.enum(["pre_tax", "gross"]);
const refundPolicySchema = z.enum(["carry_negative", "unpaid_only"]);
const scopeTypeSchema = z.enum([
	"account",
	"product",
	"price",
	"checkout_session",
	"payment_intent",
]);
const ledgerKindSchema = z.enum([
	"allocation_credit",
	"allocation_released",
	"pending_refund_debit",
	"refund_debit",
	"payout_reserved",
	"payout_settled",
	"payout_released",
]);
const payoutStatusSchema = z.enum([
	"pending",
	"processing",
	"succeeded",
	"failed",
]);

const splitDestinationSchema = z.object({
	type: z.literal("mobile_money"),
	phoneNumber: z.string(),
});

const moneySchema = z.object({
	amount: z.number().int(),
	currency: currencySchema,
});

const shareSchema = z.union([
	z.object({
		recipientId: z.string(),
		basisPoints: z.number().int(),
	}),
	z.object({
		recipientId: z.string(),
		fixedAmount: z.number().int(),
	}),
]);

const jsonStringSchema = z.string();

const parseJsonColumn = <T extends z.ZodType>(schema: T) =>
	z.preprocess((value) => {
		const asString = jsonStringSchema.safeParse(value);
		if (!asString.success) return value;
		try {
			return JSON.parse(asString.data);
		} catch {
			return value;
		}
	}, schema);

const isoTimestampSchema = z
	.union([z.date(), z.string()])
	.transform((value) => {
		const date = value instanceof Date ? value : new Date(value);
		if (Number.isNaN(date.getTime())) {
			throw new SenlyError(`Invalid timestamp value: ${String(value)}.`);
		}
		return date.toISOString();
	});

const nullableIsoTimestampSchema = isoTimestampSchema.nullable().default(null);

const booleanColumnSchema = z
	.union([z.boolean(), z.number().int()])
	.transform((value) => Boolean(value));

const recipientRowSchema = z
	.object({
		id: z.string(),
		name: z.string(),
		external_id: z.string().nullable().default(null),
		status: statusSchema,
		destination_type: destinationTypeSchema,
		destination_phone: z.string(),
		mode: modeSchema,
		minimum_payout_json: parseJsonColumn(z.array(moneySchema)).default([]),
		payout_fee_json: parseJsonColumn(z.array(moneySchema)).default([]),
		metadata_json: parseJsonColumn(metadataSchema).default({}),
		created_at: isoTimestampSchema,
		updated_at: isoTimestampSchema,
	})
	.transform((parsed): SplitRecipient => ({
		id: parsed.id,
		name: parsed.name,
		externalId: parsed.external_id,
		status: parsed.status,
		destination: {
			type: parsed.destination_type,
			phoneNumber: parsed.destination_phone,
		},
		mode: parsed.mode,
		minimumPayout: parsed.minimum_payout_json,
		payoutFee: parsed.payout_fee_json,
		metadata: parsed.metadata_json,
		createdAt: parsed.created_at,
		updatedAt: parsed.updated_at,
	}));

const recipientRowListSchema = z.array(recipientRowSchema);

const recipientIdOnlySchema = z.object({
	id: z.string(),
});

const ruleRowSchema = z
	.object({
		id: z.string(),
		scope_type: scopeTypeSchema,
		scope_id: z.string().nullable().default(null),
		currency: currencySchema,
		active_scope_key: z.string().nullable().default(null),
		base: baseSchema,
		refund_policy: refundPolicySchema,
		release_delay_hours: z.number().int(),
		shares_json: parseJsonColumn(z.array(shareSchema)),
		active: booleanColumnSchema,
		created_at: isoTimestampSchema,
		archived_at: nullableIsoTimestampSchema,
	})
	.transform((parsed): SplitRule => ({
		id: parsed.id,
		scope: reconstructRuleScope(parsed.scope_type, parsed.scope_id),
		currency: parsed.currency,
		base: parsed.base,
		refundPolicy: parsed.refund_policy,
		releaseDelayHours: parsed.release_delay_hours,
		shares: parsed.shares_json,
		active: parsed.active,
		createdAt: parsed.created_at,
		archivedAt: parsed.archived_at,
	}));

const ruleRowListSchema = z.array(ruleRowSchema);

const ledgerRowSchema = z
	.object({
		id: z.string(),
		recipient_id: z.string(),
		currency: currencySchema,
		kind: ledgerKindSchema,
		amount: z.number().int(),
		rule_id: z.string().nullable().default(null),
		refund_policy: refundPolicySchema.nullable().default(null),
		payment_intent_id: z.string().nullable().default(null),
		line_item_id: z.string().nullable().default(null),
		refund_id: z.string().nullable().default(null),
		split_payout_id: z.string().nullable().default(null),
		available_at: nullableIsoTimestampSchema,
		idempotency_key: z.string(),
		created_at: isoTimestampSchema,
	})
	.transform((parsed): StoredSplitLedgerEntry => ({
		id: parsed.id,
		recipientId: parsed.recipient_id,
		currency: parsed.currency,
		kind: parsed.kind,
		amount: parsed.amount,
		ruleId: parsed.rule_id,
		refundPolicy: parsed.refund_policy,
		paymentIntentId: parsed.payment_intent_id,
		lineItemId: parsed.line_item_id,
		refundId: parsed.refund_id,
		splitPayoutId: parsed.split_payout_id,
		availableAt: parsed.available_at,
		idempotencyKey: parsed.idempotency_key,
		createdAt: parsed.created_at,
	}));

const ledgerRowListSchema = z.array(ledgerRowSchema);

const payoutRowSchema = z
	.object({
		id: z.string(),
		recipient_id: z.string(),
		currency: currencySchema,
		explicit_amount: booleanColumnSchema.nullable().optional(),
		gross_amount: z.number().int(),
		fee_amount: z.number().int(),
		net_amount: z.number().int(),
		status: payoutStatusSchema,
		provider_originator_conversation_id: z.string().nullable().default(null),
		provider_conversation_id: z.string().nullable().default(null),
		provider_transaction_id: z.string().nullable().default(null),
		retried_from_id: z.string().nullable().default(null),
		failure_code: z.string().nullable().default(null),
		retryable: booleanColumnSchema,
		idempotency_key: z.string(),
		created_at: isoTimestampSchema,
		completed_at: nullableIsoTimestampSchema,
	})
	.transform((parsed): StoredSplitPayout => ({
		id: parsed.id,
		recipientId: parsed.recipient_id,
		currency: parsed.currency,
		explicitAmount: parsed.explicit_amount ?? null,
		grossAmount: parsed.gross_amount,
		feeAmount: parsed.fee_amount,
		netAmount: parsed.net_amount,
		status: parsed.status,
		providerOriginatorConversationId:
			parsed.provider_originator_conversation_id,
		providerConversationId: parsed.provider_conversation_id,
		providerTransactionId: parsed.provider_transaction_id,
		retriedFromId: parsed.retried_from_id,
		failureCode: parsed.failure_code,
		retryable: parsed.retryable,
		idempotencyKey: parsed.idempotency_key,
		createdAt: parsed.created_at,
		completedAt: parsed.completed_at,
	}));

const payoutRowListSchema = z.array(payoutRowSchema);

const encodeBase64Url = (value: string): string => {
	const bytes = textEncoder.encode(value);
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
};

const decodeBase64Url = (encoded: string): string => {
	if (!BASE64URL_RE.test(encoded)) {
		throw new ApiError("Invalid pagination cursor.", "INVALID_CURSOR", 400);
	}
	const padded = encoded
		.replace(/-/g, "+")
		.replace(/_/g, "/")
		.padEnd(encoded.length + ((4 - (encoded.length % 4)) % 4), "=");
	let binary: string;
	try {
		binary = atob(padded);
	} catch {
		throw new ApiError("Invalid pagination cursor.", "INVALID_CURSOR", 400);
	}
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return textDecoder.decode(bytes);
};

export const createSplitId = (prefix: SplitIdPrefix): string =>
	`${prefix}_${uuidv7()}`;

export const encodeSplitCursor = (createdAt: string, id: string): string =>
	encodeBase64Url(`${createdAt}|${id}`);

export const decodeSplitCursor = (cursor: string): SplitCursor => {
	const decoded = decodeBase64Url(cursor);
	const separator = decoded.indexOf("|");
	if (separator <= 0 || separator === decoded.length - 1) {
		throw new ApiError("Invalid pagination cursor.", "INVALID_CURSOR", 400);
	}
	const createdAt = decoded.slice(0, separator);
	const id = decoded.slice(separator + 1);
	if (id.includes("|") || Number.isNaN(Date.parse(createdAt))) {
		throw new ApiError("Invalid pagination cursor.", "INVALID_CURSOR", 400);
	}
	return { createdAt, id };
};

export const normalizeSplitDestination = (
	destination: SplitDestination,
): SplitDestination => {
	const parsed = splitDestinationSchema.safeParse(destination);
	if (!parsed.success) {
		throw splitsErrors.invalidDestination();
	}
	const normalizedDigits = tryNormalizePhoneNumber(parsed.data.phoneNumber);
	if (!normalizedDigits) {
		throw splitsErrors.invalidDestination();
	}
	return {
		type: "mobile_money",
		phoneNumber: `+${normalizedDigits}`,
	};
};

const parseValidationInput = <T>(
	schema: z.ZodType<T>,
	value: unknown,
	label: string,
): T => {
	const parsed = schema.safeParse(value);
	if (!parsed.success) {
		throw new ApiError(`Invalid ${label}.`, "VALIDATION_ERROR", 400);
	}
	return parsed.data;
};

const requireSupportedSplitCurrency = (
	currency: SplitCurrency,
): SplitCurrency => {
	if (!isCurrency(currency) || currency !== DEFAULT_CURRENCY) {
		throw new ApiError(
			`Split currency must be ${DEFAULT_CURRENCY}; got ${JSON.stringify(currency)}.`,
			"VALIDATION_ERROR",
			400,
		);
	}
	return currency;
};

const requireNonEmptyString = (value: string, label: string): string => {
	const trimmed = value.trim();
	if (trimmed.length === 0) {
		throw new ApiError(
			`${label} must be a non-empty string.`,
			"VALIDATION_ERROR",
			400,
		);
	}
	return trimmed;
};

const requireSafeInt = (
	value: number,
	label: string,
	min: number,
	max?: number,
): number => {
	if (
		!Number.isSafeInteger(value) ||
		value < min ||
		(max !== undefined && value > max)
	) {
		throw new ApiError(
			`${label} must be an integer >= ${min}; got ${value}.`,
			"VALIDATION_ERROR",
			400,
		);
	}
	return value;
};

const toDate = (value: Date | string, label: string): Date => {
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) {
		throw new ApiError(
			`${label} must be a valid timestamp.`,
			"VALIDATION_ERROR",
			400,
		);
	}
	return date;
};

const resolvePageLimit = (limit?: number): number => {
	if (limit === undefined) return DEFAULT_LIST_LIMIT;
	return requireSafeInt(limit, "limit", 1, MAX_LIST_LIMIT);
};

const validateRecipientMoneyEntries = (
	fieldName: string,
	entries: readonly Money<SplitCurrency>[] | undefined,
	options: { allowZero: boolean; floor?: number },
): readonly Money<SplitCurrency>[] => {
	if (entries === undefined) return [];
	const seen = new Set<Currency>();
	const resolved: Money<SplitCurrency>[] = [];
	const minAmount = options.allowZero ? 0 : (options.floor ?? 1);

	for (let index = 0; index < entries.length; index += 1) {
		const entry = entries[index];
		if (!entry) continue;
		const currency = requireSupportedSplitCurrency(entry.currency);
		if (seen.has(currency)) {
			throw new ApiError(
				`${fieldName} has more than one entry for ${currency}.`,
				"VALIDATION_ERROR",
				400,
			);
		}
		const amount = requireSafeInt(
			entry.amount,
			`${fieldName}[${index}].amount`,
			minAmount,
		);
		seen.add(currency);
		resolved.push({ amount, currency });
	}
	return resolved;
};

const splitRuleScopeParts = (scope: SplitRuleScope): SplitRuleScopeParts => {
	switch (scope.type) {
		case "account":
			return { scopeType: "account", scopeId: null };
		case "product":
			return {
				scopeType: "product",
				scopeId: requireNonEmptyString(scope.productId, "scope.productId"),
			};
		case "price":
			return {
				scopeType: "price",
				scopeId: requireNonEmptyString(scope.priceId, "scope.priceId"),
			};
		case "checkout_session":
			return {
				scopeType: "checkout_session",
				scopeId: requireNonEmptyString(
					scope.checkoutSessionId,
					"scope.checkoutSessionId",
				),
			};
		case "payment_intent":
			return {
				scopeType: "payment_intent",
				scopeId: requireNonEmptyString(
					scope.paymentIntentId,
					"scope.paymentIntentId",
				),
			};
	}
};

const reconstructRuleScope = (
	scopeType: SplitRuleScope["type"],
	scopeId: string | null,
): SplitRuleScope => {
	switch (scopeType) {
		case "account":
			return { type: "account" };
		case "product":
			if (!scopeId) {
				throw new SenlyError("product split rule is missing scope_id.");
			}
			return { type: "product", productId: scopeId };
		case "price":
			if (!scopeId) {
				throw new SenlyError("price split rule is missing scope_id.");
			}
			return { type: "price", priceId: scopeId };
		case "checkout_session":
			if (!scopeId) {
				throw new SenlyError(
					"checkout_session split rule is missing scope_id.",
				);
			}
			return { type: "checkout_session", checkoutSessionId: scopeId };
		case "payment_intent":
			if (!scopeId) {
				throw new SenlyError("payment_intent split rule is missing scope_id.");
			}
			return { type: "payment_intent", paymentIntentId: scopeId };
	}
};

export const buildActiveScopeKey = (
	scope: SplitRuleScope,
	currency: SplitCurrency,
): string => {
	const { scopeType, scopeId } = splitRuleScopeParts(scope);
	return `${scopeType}:${scopeId ?? "*"}:${currency}`;
};

export const toPublicSplitLedgerEntry = (
	entry: StoredSplitLedgerEntry,
): SplitLedgerEntry => ({
	id: entry.id,
	recipientId: entry.recipientId,
	currency: entry.currency,
	kind: entry.kind,
	amount: entry.amount,
	ruleId: entry.ruleId,
	paymentIntentId: entry.paymentIntentId,
	lineItemId: entry.lineItemId,
	refundId: entry.refundId,
	splitPayoutId: entry.splitPayoutId,
	availableAt: entry.availableAt,
	createdAt: entry.createdAt,
});

export const toPublicSplitPayout = (
	payout: StoredSplitPayout,
): SplitPayout => ({
	id: payout.id,
	recipientId: payout.recipientId,
	currency: payout.currency,
	grossAmount: payout.grossAmount,
	feeAmount: payout.feeAmount,
	netAmount: payout.netAmount,
	status: payout.status,
	providerTransactionId: payout.providerTransactionId,
	retriedFromId: payout.retriedFromId,
	failureCode: payout.failureCode,
	retryable: payout.retryable,
	createdAt: payout.createdAt,
	completedAt: payout.completedAt,
});

const appendDescCursorWhere = (
	where: Where[],
	cursor: string | undefined,
): void => {
	if (!cursor) return;
	const decoded = decodeSplitCursor(cursor);
	const cursorDate = new Date(decoded.createdAt);
	where.push(
		{ field: "created_at", value: cursorDate, operator: "lte" },
		{ field: "created_at", value: cursorDate, operator: "lt", connector: "OR" },
		{ field: "id", value: decoded.id, operator: "lt", connector: "OR" },
	);
};

const toPaginatedResult = <T extends { id: string; createdAt: string }>(
	items: T[],
	limit: number,
): PaginatedResult<T> => {
	const hasMore = items.length > limit;
	const data = hasMore ? items.slice(0, limit) : items;
	const last = data[data.length - 1];
	return {
		data,
		nextCursor:
			hasMore && last ? encodeSplitCursor(last.createdAt, last.id) : null,
	};
};

export const createRecipient = async (
	adapter: DBTransactionAdapter,
	input: CreateRecipientInput,
): Promise<SplitRecipient> => {
	const name = requireNonEmptyString(input.name, "name");
	const destination = normalizeSplitDestination(input.destination);
	const mode =
		input.mode === undefined
			? "instant"
			: parseValidationInput(modeSchema, input.mode, "mode");
	const minimumPayout = validateRecipientMoneyEntries(
		"minimumPayout",
		input.minimumPayout,
		{ allowZero: false, floor: DEFAULT_MINIMUM_PAYOUT_MINOR_UNITS },
	);
	const payoutFee = validateRecipientMoneyEntries(
		"payoutFee",
		input.payoutFee,
		{
			allowZero: true,
		},
	);
	const metadata =
		input.metadata === undefined
			? {}
			: parseValidationInput(metadataSchema, input.metadata, "metadata");
	const externalId =
		input.externalId === undefined || input.externalId === null
			? null
			: requireNonEmptyString(input.externalId, "externalId");

	const currentAdapter = await getCurrentAdapter(adapter);
	const now = await currentAdapter.now();
	// SAFETY: `split_recipients` insert fields match this plugin's schema; core `ModelMap` does not include plugin tables.
	const data = {
		id: createSplitId("spr"),
		name,
		external_id: externalId,
		status: "active",
		destination_type: destination.type,
		destination_phone: destination.phoneNumber,
		mode,
		minimum_payout_json: minimumPayout,
		payout_fee_json: payoutFee,
		metadata_json: metadata,
		created_at: now,
		updated_at: now,
	} as never;

	const row = await currentAdapter.create({
		model: RECIPIENTS_MODEL,
		data,
		forceAllowId: true,
	});
	return recipientRowSchema.parse(row);
};

export const findRecipientById = async (
	adapter: DBTransactionAdapter,
	recipientId: string,
): Promise<SplitRecipient | null> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const row = await currentAdapter.findOne({
		model: RECIPIENTS_MODEL,
		where: [{ field: "id", value: recipientId }],
	});
	return row ? recipientRowSchema.parse(row) : null;
};

export const listRecipients = async (
	adapter: DBTransactionAdapter,
	input?: ListRecipientsInput,
): Promise<PaginatedResult<SplitRecipient>> => {
	const limit = resolvePageLimit(input?.limit);
	const where: Where[] = [];
	if (input?.status !== undefined) {
		where.push({
			field: "status",
			value: parseValidationInput(statusSchema, input.status, "status"),
		});
	}
	if (input?.externalId !== undefined) {
		where.push({ field: "external_id", value: input.externalId });
	}
	appendDescCursorWhere(where, input?.cursor);

	const currentAdapter = await getCurrentAdapter(adapter);
	const rows = await currentAdapter.findMany({
		model: RECIPIENTS_MODEL,
		where: where.length > 0 ? where : undefined,
		limit: limit + 1,
		sortBy: { field: "created_at", direction: "desc" },
	});
	return toPaginatedResult(recipientRowListSchema.parse(rows), limit);
};

export const updateRecipient = async (
	adapter: DBTransactionAdapter,
	input: UpdateRecipientInput,
): Promise<SplitRecipient> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const now = await currentAdapter.now();
	const fields: RecipientUpdateRow = {
		updated_at: now,
	};

	if (input.name !== undefined) {
		fields.name = requireNonEmptyString(input.name, "name");
	}
	if (input.destination !== undefined) {
		const normalized = normalizeSplitDestination(input.destination);
		fields.destination_type = normalized.type;
		fields.destination_phone = normalized.phoneNumber;
	}
	if (input.mode !== undefined) {
		fields.mode = parseValidationInput(modeSchema, input.mode, "mode");
	}
	if (input.minimumPayout !== undefined) {
		fields.minimum_payout_json = validateRecipientMoneyEntries(
			"minimumPayout",
			input.minimumPayout,
			{ allowZero: false, floor: DEFAULT_MINIMUM_PAYOUT_MINOR_UNITS },
		);
	}
	if (input.payoutFee !== undefined) {
		fields.payout_fee_json = validateRecipientMoneyEntries(
			"payoutFee",
			input.payoutFee,
			{ allowZero: true },
		);
	}
	if (input.metadata !== undefined) {
		fields.metadata_json = parseValidationInput(
			metadataSchema,
			input.metadata,
			"metadata",
		);
	}

	// SAFETY: `split_recipients` update fields match this plugin's schema; core `ModelMap` does not include plugin tables.
	const update = fields as never;
	const row = await currentAdapter.update({
		model: RECIPIENTS_MODEL,
		where: [{ field: "id", value: input.recipientId }],
		update,
	});
	if (!row) {
		throw splitsErrors.recipientNotFound();
	}
	return recipientRowSchema.parse(row);
};

export const setRecipientStatus = async (
	adapter: DBTransactionAdapter,
	recipientId: string,
	status: SplitRecipientStatus,
): Promise<SplitRecipient> => {
	const validatedStatus = parseValidationInput(statusSchema, status, "status");
	const currentAdapter = await getCurrentAdapter(adapter);
	const now = await currentAdapter.now();
	// SAFETY: `split_recipients` status update matches this plugin's schema; core `ModelMap` does not include plugin tables.
	const update = {
		status: validatedStatus,
		updated_at: now,
	} as never;
	const row = await currentAdapter.update({
		model: RECIPIENTS_MODEL,
		where: [{ field: "id", value: recipientId }],
		update,
	});
	if (!row) {
		throw splitsErrors.recipientNotFound();
	}
	return recipientRowSchema.parse(row);
};

export const lockRecipientRow = async (
	adapter: DBTransactionAdapter,
	recipientId: string,
): Promise<SplitRecipient | null> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const [row] = await currentAdapter.findMany({
		model: RECIPIENTS_MODEL,
		where: [{ field: "id", value: recipientId }],
		limit: 1,
		lock: "update",
	});
	return row ? recipientRowSchema.parse(row) : null;
};

export const createRule = async (
	adapter: DBTransactionAdapter,
	input: CreateRuleInput,
): Promise<SplitRule> => {
	const currency = requireSupportedSplitCurrency(input.currency);
	const { scopeType, scopeId } = splitRuleScopeParts(input.scope);
	validateRuleShares(input.shares);
	const base =
		input.base === undefined
			? "pre_tax"
			: parseValidationInput(baseSchema, input.base, "base");
	const refundPolicy =
		input.refundPolicy === undefined
			? "carry_negative"
			: parseValidationInput(
					refundPolicySchema,
					input.refundPolicy,
					"refundPolicy",
				);
	const releaseDelayHours =
		input.releaseDelayHours === undefined
			? 0
			: requireSafeInt(input.releaseDelayHours, "releaseDelayHours", 0);

	const currentAdapter = await getCurrentAdapter(adapter);

	const recipientIds = input.shares.map((share) => share.recipientId);
	const existingRecipients = await currentAdapter.findMany({
		model: RECIPIENTS_MODEL,
		where: [{ field: "id", value: recipientIds, operator: "in" }],
		limit: recipientIds.length,
	});
	const existingRecipientIds = new Set(
		existingRecipients.map((row) => recipientIdOnlySchema.parse(row).id),
	);
	for (const recipientId of recipientIds) {
		if (!existingRecipientIds.has(recipientId)) {
			throw splitsErrors.recipientNotFound();
		}
	}

	const activeScopeKey = buildActiveScopeKey(input.scope, currency);
	const existingActive = await currentAdapter.findOne({
		model: RULES_MODEL,
		where: [
			{ field: "active_scope_key", value: activeScopeKey },
			{ field: "active", value: true },
		],
	});
	if (existingActive) {
		throw splitsErrors.ruleConflict();
	}

	const now = await currentAdapter.now();
	// SAFETY: `split_rules` insert fields match this plugin's schema; core `ModelMap` does not include plugin tables.
	const data = {
		id: createSplitId("spru"),
		scope_type: scopeType,
		scope_id: scopeId,
		currency,
		active_scope_key: activeScopeKey,
		base,
		refund_policy: refundPolicy,
		release_delay_hours: releaseDelayHours,
		shares_json: [...input.shares],
		active: true,
		created_at: now,
		archived_at: null,
	} as never;

	try {
		const row = await runInSavepoint(() =>
			currentAdapter.create({
				model: RULES_MODEL,
				data,
				forceAllowId: true,
			}),
		);
		return ruleRowSchema.parse(row);
	} catch (error) {
		if (violatesConstraint(error, RULE_ACTIVE_SCOPE_CONSTRAINT)) {
			throw splitsErrors.ruleConflict();
		}
		throw error;
	}
};

export const findRuleById = async (
	adapter: DBTransactionAdapter,
	ruleId: string,
): Promise<SplitRule | null> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const row = await currentAdapter.findOne({
		model: RULES_MODEL,
		where: [{ field: "id", value: ruleId }],
	});
	return row ? ruleRowSchema.parse(row) : null;
};

export const findActiveRuleByScope = async (
	adapter: DBTransactionAdapter,
	scope: SplitRuleScope,
	currency: SplitCurrency,
): Promise<SplitRule | null> => {
	const activeScopeKey = buildActiveScopeKey(scope, currency);
	const currentAdapter = await getCurrentAdapter(adapter);
	const row = await currentAdapter.findOne({
		model: RULES_MODEL,
		where: [
			{ field: "active_scope_key", value: activeScopeKey },
			{ field: "active", value: true },
		],
	});
	return row ? ruleRowSchema.parse(row) : null;
};

export const listRules = async (
	adapter: DBTransactionAdapter,
	input?: ListRulesInput,
): Promise<PaginatedResult<SplitRule>> => {
	const limit = resolvePageLimit(input?.limit);
	const where: Where[] = [];
	if (input?.scopeType !== undefined) {
		where.push({
			field: "scope_type",
			value: parseValidationInput(
				scopeTypeSchema,
				input.scopeType,
				"scopeType",
			),
		});
	}
	if (input?.active !== undefined) {
		where.push({ field: "active", value: input.active });
	}
	appendDescCursorWhere(where, input?.cursor);

	const currentAdapter = await getCurrentAdapter(adapter);
	const rows = await currentAdapter.findMany({
		model: RULES_MODEL,
		where: where.length > 0 ? where : undefined,
		limit: limit + 1,
		sortBy: { field: "created_at", direction: "desc" },
	});
	return toPaginatedResult(ruleRowListSchema.parse(rows), limit);
};

export const archiveRule = async (
	adapter: DBTransactionAdapter,
	ruleId: string,
): Promise<SplitRule> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const existing = await findRuleById(currentAdapter, ruleId);
	if (!existing) {
		throw splitsErrors.ruleNotFound();
	}
	if (!existing.active) {
		return existing;
	}
	const now = await currentAdapter.now();
	// SAFETY: `split_rules` archive update matches this plugin's schema; core `ModelMap` does not include plugin tables.
	const update = {
		active: false,
		active_scope_key: null,
		archived_at: now,
	} as never;
	const row = await currentAdapter.update({
		model: RULES_MODEL,
		where: [{ field: "id", value: ruleId }],
		update,
	});
	if (!row) {
		throw splitsErrors.ruleNotFound();
	}
	return ruleRowSchema.parse(row);
};

export const appendLedgerEntry = async (
	adapter: DBTransactionAdapter,
	input: AppendLedgerEntryInput,
): Promise<{ entry: StoredSplitLedgerEntry; created: boolean }> => {
	const currency = requireSupportedSplitCurrency(input.currency);
	const recipientId = requireNonEmptyString(input.recipientId, "recipientId");
	const kind = ledgerKindSchema.parse(input.kind);
	if (!Number.isSafeInteger(input.amount)) {
		throw new SenlyError(
			`Ledger entry amount must be a safe integer; got ${input.amount}.`,
		);
	}
	const idempotencyKey = requireNonEmptyString(
		input.idempotencyKey,
		"idempotencyKey",
	);
	const refundPolicy =
		input.refundPolicy === undefined || input.refundPolicy === null
			? null
			: refundPolicySchema.parse(input.refundPolicy);
	const availableAt =
		input.availableAt === undefined || input.availableAt === null
			? null
			: toDate(input.availableAt, "availableAt");

	const currentAdapter = await getCurrentAdapter(adapter);
	const existing = await currentAdapter.findOne({
		model: LEDGER_MODEL,
		where: [{ field: "idempotency_key", value: idempotencyKey }],
	});
	if (existing) {
		return { entry: ledgerRowSchema.parse(existing), created: false };
	}

	const createdAt =
		input.createdAt === undefined
			? await currentAdapter.now()
			: toDate(input.createdAt, "createdAt");

	// SAFETY: `split_ledger_entries` insert fields match this plugin's schema; core `ModelMap` does not include plugin tables.
	const data = {
		id: createSplitId("sple"),
		recipient_id: recipientId,
		currency,
		kind,
		amount: input.amount,
		rule_id: input.ruleId ?? null,
		refund_policy: refundPolicy,
		payment_intent_id: input.paymentIntentId ?? null,
		line_item_id: input.lineItemId ?? null,
		refund_id: input.refundId ?? null,
		split_payout_id: input.splitPayoutId ?? null,
		available_at: availableAt,
		idempotency_key: idempotencyKey,
		created_at: createdAt,
	} as never;

	try {
		const row = await runInSavepoint(() =>
			currentAdapter.create({
				model: LEDGER_MODEL,
				data,
				forceAllowId: true,
			}),
		);
		return { entry: ledgerRowSchema.parse(row), created: true };
	} catch (error) {
		if (
			violatesConstraint(error, LEDGER_IDEMPOTENCY_CONSTRAINT) ||
			isUniqueConstraintViolation(error)
		) {
			const raced = await currentAdapter.findOne({
				model: LEDGER_MODEL,
				where: [{ field: "idempotency_key", value: idempotencyKey }],
			});
			if (raced) {
				return { entry: ledgerRowSchema.parse(raced), created: false };
			}
		}
		throw error;
	}
};

export const findLedgerEntriesByRecipient = async (
	adapter: DBTransactionAdapter,
	input: FindLedgerEntriesByRecipientInput,
): Promise<PaginatedResult<StoredSplitLedgerEntry>> => {
	const limit = resolvePageLimit(input.limit);
	const where: Where[] = [{ field: "recipient_id", value: input.recipientId }];
	if (input.currency !== undefined) {
		where.push({ field: "currency", value: input.currency });
	}
	appendDescCursorWhere(where, input.cursor);

	const currentAdapter = await getCurrentAdapter(adapter);
	const rows = await currentAdapter.findMany({
		model: LEDGER_MODEL,
		where,
		limit: limit + 1,
		sortBy: { field: "created_at", direction: "desc" },
	});
	return toPaginatedResult(ledgerRowListSchema.parse(rows), limit);
};

export const findAllLedgerEntriesByRecipient = async (
	adapter: DBTransactionAdapter,
	input: { recipientId: string; currency: SplitCurrency },
): Promise<StoredSplitLedgerEntry[]> => {
	const entries: StoredSplitLedgerEntry[] = [];
	let cursor: string | undefined;
	for (;;) {
		const page = await findLedgerEntriesByRecipient(adapter, {
			recipientId: input.recipientId,
			currency: input.currency,
			limit: FULL_DRAIN_BATCH,
			cursor,
		});
		entries.push(...page.data);
		if (!page.nextCursor) return entries;
		cursor = page.nextCursor;
	}
};

export const findLedgerEntriesByPaymentIntent = async (
	adapter: DBTransactionAdapter,
	paymentIntentId: string,
	options?: { recipientId?: string; currency?: SplitCurrency },
): Promise<StoredSplitLedgerEntry[]> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const baseWhere: Where[] = [
		{ field: "payment_intent_id", value: paymentIntentId },
	];
	if (options?.recipientId !== undefined) {
		baseWhere.push({ field: "recipient_id", value: options.recipientId });
	}
	if (options?.currency !== undefined) {
		baseWhere.push({ field: "currency", value: options.currency });
	}

	const entries: StoredSplitLedgerEntry[] = [];
	let cursor: { createdAt: Date; id: string } | null = null;
	for (;;) {
		const where: Where[] = [...baseWhere];
		if (cursor) {
			where.push(
				{ field: "created_at", value: cursor.createdAt, operator: "gte" },
				{
					field: "created_at",
					value: cursor.createdAt,
					operator: "gt",
					connector: "OR",
				},
				{ field: "id", value: cursor.id, operator: "gt", connector: "OR" },
			);
		}
		const rows = await currentAdapter.findMany({
			model: LEDGER_MODEL,
			where,
			limit: FULL_DRAIN_BATCH,
			sortBy: { field: "created_at", direction: "asc" },
		});
		const parsed = ledgerRowListSchema.parse(rows);
		entries.push(...parsed);
		if (parsed.length < FULL_DRAIN_BATCH) return entries;
		const last = parsed[parsed.length - 1];
		if (!last) return entries;
		cursor = { createdAt: new Date(last.createdAt), id: last.id };
	}
};

export const findUnreleasedCreditsDue = async (
	adapter: DBTransactionAdapter,
	input?: FindUnreleasedCreditsDueInput,
): Promise<StoredSplitLedgerEntry[]> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const limit =
		input?.limit === undefined
			? MAX_LIST_LIMIT
			: requireSafeInt(input.limit, "limit", 1, 500);
	const asOfDate = input?.includeFuture
		? null
		: input?.asOf !== undefined
			? toDate(input.asOf, "asOf")
			: await currentAdapter.now();

	const baseWhere: Where[] = [
		{ field: "kind", value: "allocation_credit" },
		{ field: "available_at", value: null, operator: "ne" },
	];
	if (asOfDate !== null) {
		baseWhere.push({
			field: "available_at",
			value: asOfDate,
			operator: "lte",
		});
	}
	if (input?.recipientId !== undefined) {
		baseWhere.push({ field: "recipient_id", value: input.recipientId });
	}
	if (input?.paymentIntentId !== undefined) {
		baseWhere.push({
			field: "payment_intent_id",
			value: input.paymentIntentId,
		});
	}

	const due: StoredSplitLedgerEntry[] = [];
	let cursor: { availableAt: Date; id: string } | null = null;

	while (due.length < limit) {
		const where: Where[] = [...baseWhere];
		if (cursor) {
			where.push(
				{ field: "available_at", value: cursor.availableAt, operator: "gte" },
				{
					field: "available_at",
					value: cursor.availableAt,
					operator: "gt",
					connector: "OR",
				},
				{ field: "id", value: cursor.id, operator: "gt", connector: "OR" },
			);
		}

		const batchRows = await currentAdapter.findMany({
			model: LEDGER_MODEL,
			where,
			limit: UNRELEASED_SCAN_BATCH,
			sortBy: { field: "available_at", direction: "asc" },
		});
		if (batchRows.length === 0) break;

		const batch = ledgerRowListSchema.parse(batchRows);
		const releaseKeys = batch.map(
			(entry) => `${RELEASE_KEY_PREFIX}${entry.id}`,
		);
		const releasedRows = await currentAdapter.findMany({
			model: LEDGER_MODEL,
			where: [
				{ field: "kind", value: "allocation_released" },
				{ field: "idempotency_key", value: releaseKeys, operator: "in" },
			],
			limit: releaseKeys.length,
		});
		const releasedKeys = new Set(
			ledgerRowListSchema.parse(releasedRows).map((row) => row.idempotencyKey),
		);

		for (const entry of batch) {
			if (!releasedKeys.has(`${RELEASE_KEY_PREFIX}${entry.id}`)) {
				due.push(entry);
				if (due.length >= limit) break;
			}
		}

		if (batch.length < UNRELEASED_SCAN_BATCH) break;
		const last = batch[batch.length - 1];
		if (!last || last.availableAt === null) break;
		cursor = { availableAt: new Date(last.availableAt), id: last.id };
	}

	return due;
};

export const createSplitPayoutRow = async (
	adapter: DBTransactionAdapter,
	input: CreateSplitPayoutInput,
): Promise<StoredSplitPayout> => {
	const currency = requireSupportedSplitCurrency(input.currency);
	const recipientId = requireNonEmptyString(input.recipientId, "recipientId");
	const grossAmount = requireSafeInt(input.grossAmount, "grossAmount", 1);
	const feeAmount =
		input.feeAmount === undefined
			? 0
			: requireSafeInt(input.feeAmount, "feeAmount", 0);
	const netAmount = requireSafeInt(input.netAmount, "netAmount", 1);
	if (grossAmount !== feeAmount + netAmount) {
		throw new SenlyError(
			`Split payout amounts must satisfy grossAmount === feeAmount + netAmount; got ${grossAmount} !== ${feeAmount} + ${netAmount}.`,
		);
	}
	const status =
		input.status === undefined
			? "pending"
			: payoutStatusSchema.parse(input.status);
	const idempotencyKey = requireNonEmptyString(
		input.idempotencyKey,
		"idempotencyKey",
	);

	const currentAdapter = await getCurrentAdapter(adapter);
	const createdAt =
		input.createdAt === undefined
			? await currentAdapter.now()
			: toDate(input.createdAt, "createdAt");
	const completedAt =
		input.completedAt === undefined || input.completedAt === null
			? null
			: toDate(input.completedAt, "completedAt");

	// SAFETY: `split_payouts` insert fields match this plugin's schema; core `ModelMap` does not include plugin tables.
	const data = {
		id: createSplitId("sppo"),
		recipient_id: recipientId,
		currency,
		explicit_amount: input.explicitAmount ?? null,
		gross_amount: grossAmount,
		fee_amount: feeAmount,
		net_amount: netAmount,
		status,
		provider_originator_conversation_id:
			input.providerOriginatorConversationId ?? null,
		provider_conversation_id: input.providerConversationId ?? null,
		provider_transaction_id: input.providerTransactionId ?? null,
		retried_from_id: input.retriedFromId ?? null,
		failure_code: input.failureCode ?? null,
		retryable: input.retryable ?? false,
		idempotency_key: idempotencyKey,
		created_at: createdAt,
		completed_at: completedAt,
	} as never;

	const row = await currentAdapter.create({
		model: PAYOUTS_MODEL,
		data,
		forceAllowId: true,
	});
	return payoutRowSchema.parse(row);
};

export const findSplitPayoutById = async (
	adapter: DBTransactionAdapter,
	splitPayoutId: string,
): Promise<StoredSplitPayout | null> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const row = await currentAdapter.findOne({
		model: PAYOUTS_MODEL,
		where: [{ field: "id", value: splitPayoutId }],
	});
	return row ? payoutRowSchema.parse(row) : null;
};

export const findSplitPayoutByIdempotencyKey = async (
	adapter: DBTransactionAdapter,
	idempotencyKey: string,
): Promise<StoredSplitPayout | null> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const row = await currentAdapter.findOne({
		model: PAYOUTS_MODEL,
		where: [{ field: "idempotency_key", value: idempotencyKey }],
	});
	return row ? payoutRowSchema.parse(row) : null;
};

export const findSplitPayoutByConversation = async (
	adapter: DBTransactionAdapter,
	input: FindSplitPayoutByConversationInput,
): Promise<StoredSplitPayout | null> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	if (input.originatorConversationId) {
		const byOriginator = await currentAdapter.findOne({
			model: PAYOUTS_MODEL,
			where: [
				{
					field: "provider_originator_conversation_id",
					value: input.originatorConversationId,
				},
			],
		});
		if (byOriginator) return payoutRowSchema.parse(byOriginator);
	}
	if (input.conversationId) {
		const byConversation = await currentAdapter.findOne({
			model: PAYOUTS_MODEL,
			where: [
				{
					field: "provider_conversation_id",
					value: input.conversationId,
				},
			],
		});
		if (byConversation) return payoutRowSchema.parse(byConversation);
	}
	return null;
};

export const lockSplitPayoutRow = async (
	adapter: DBTransactionAdapter,
	splitPayoutId: string,
): Promise<StoredSplitPayout | null> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const [row] = await currentAdapter.findMany({
		model: PAYOUTS_MODEL,
		where: [{ field: "id", value: splitPayoutId }],
		limit: 1,
		lock: "update",
	});
	return row ? payoutRowSchema.parse(row) : null;
};

export const listSplitPayouts = async (
	adapter: DBTransactionAdapter,
	input?: ListSplitPayoutsInput,
): Promise<PaginatedResult<StoredSplitPayout>> => {
	const limit = resolvePageLimit(input?.limit);
	const where: Where[] = [];
	if (input?.recipientId !== undefined) {
		where.push({ field: "recipient_id", value: input.recipientId });
	}
	if (input?.status !== undefined) {
		where.push({
			field: "status",
			value: parseValidationInput(payoutStatusSchema, input.status, "status"),
		});
	}
	if (input?.currency !== undefined) {
		where.push({ field: "currency", value: input.currency });
	}
	appendDescCursorWhere(where, input?.cursor);

	const currentAdapter = await getCurrentAdapter(adapter);
	const rows = await currentAdapter.findMany({
		model: PAYOUTS_MODEL,
		where: where.length > 0 ? where : undefined,
		limit: limit + 1,
		sortBy: { field: "created_at", direction: "desc" },
	});
	return toPaginatedResult(payoutRowListSchema.parse(rows), limit);
};

export const findAllSplitPayoutsByRecipient = async (
	adapter: DBTransactionAdapter,
	input: { recipientId: string; currency: SplitCurrency },
): Promise<StoredSplitPayout[]> => {
	const payouts: StoredSplitPayout[] = [];
	let cursor: string | undefined;
	for (;;) {
		const page = await listSplitPayouts(adapter, {
			recipientId: input.recipientId,
			currency: input.currency,
			limit: FULL_DRAIN_BATCH,
			cursor,
		});
		payouts.push(...page.data);
		if (!page.nextCursor) return payouts;
		cursor = page.nextCursor;
	}
};

export const updateSplitPayoutRow = async (
	adapter: DBTransactionAdapter,
	input: UpdateSplitPayoutInput,
): Promise<StoredSplitPayout | null> => {
	const fields: SplitPayoutUpdateRow = {};

	if (input.status !== undefined) {
		fields.status = payoutStatusSchema.parse(input.status);
	}
	if (input.providerOriginatorConversationId !== undefined) {
		fields.provider_originator_conversation_id =
			input.providerOriginatorConversationId;
	}
	if (input.providerConversationId !== undefined) {
		fields.provider_conversation_id = input.providerConversationId;
	}
	if (input.providerTransactionId !== undefined) {
		fields.provider_transaction_id = input.providerTransactionId;
	}
	if (input.failureCode !== undefined) {
		fields.failure_code = input.failureCode;
	}
	if (input.retryable !== undefined) {
		fields.retryable = input.retryable;
	}
	if (input.completedAt !== undefined) {
		fields.completed_at =
			input.completedAt === null
				? null
				: toDate(input.completedAt, "completedAt");
	}

	const currentAdapter = await getCurrentAdapter(adapter);
	if (Object.keys(fields).length === 0) {
		return findSplitPayoutById(currentAdapter, input.splitPayoutId);
	}
	// SAFETY: `split_payouts` update fields match this plugin's schema; core `ModelMap` does not include plugin tables.
	const update = fields as never;
	const row = await currentAdapter.update({
		model: PAYOUTS_MODEL,
		where: [{ field: "id", value: input.splitPayoutId }],
		update,
	});
	return row ? payoutRowSchema.parse(row) : null;
};

export const sumRecentPayoutGrossAmount = async (
	adapter: DBTransactionAdapter,
	input: SumRecentPayoutGrossAmountInput,
): Promise<number> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const asOf = input.now ?? (await currentAdapter.now());
	const windowStart = new Date(asOf.getTime() - ROLLING_DAILY_WINDOW_MS);
	const where: Where[] = [
		{ field: "recipient_id", value: input.recipientId },
		{ field: "currency", value: input.currency },
		{
			field: "status",
			value: [...DAILY_LIMIT_PAYOUT_STATUSES],
			operator: "in",
		},
		{ field: "created_at", value: windowStart, operator: "gte" },
		{ field: "created_at", value: asOf, operator: "lte" },
	];

	if (currentAdapter.sumEach instanceof Function) {
		const [total] = await currentAdapter.sumEach({
			sums: [{ model: PAYOUTS_MODEL, field: "gross_amount", where }],
		});
		return total ?? 0;
	}

	let sum = 0;
	let cursor: string | undefined;
	for (;;) {
		const pageWhere: Where[] = [...where];
		appendDescCursorWhere(pageWhere, cursor);
		const rows = await currentAdapter.findMany({
			model: PAYOUTS_MODEL,
			where: pageWhere,
			limit: FULL_DRAIN_BATCH + 1,
			sortBy: { field: "created_at", direction: "desc" },
		});
		const page = toPaginatedResult(
			payoutRowListSchema.parse(rows),
			FULL_DRAIN_BATCH,
		);
		for (const payout of page.data) {
			sum += payout.grossAmount;
		}
		if (!page.nextCursor) return sum;
		cursor = page.nextCursor;
	}
};

export const findRecentActivePayouts = async (
	adapter: DBTransactionAdapter,
	input: SumRecentPayoutGrossAmountInput,
): Promise<StoredSplitPayout[]> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const asOf = input.now ?? (await currentAdapter.now());
	const windowStart = new Date(asOf.getTime() - ROLLING_DAILY_WINDOW_MS);
	const baseWhere: Where[] = [
		{ field: "recipient_id", value: input.recipientId },
		{ field: "currency", value: input.currency },
		{
			field: "status",
			value: [...DAILY_LIMIT_PAYOUT_STATUSES],
			operator: "in",
		},
		{ field: "created_at", value: windowStart, operator: "gte" },
		{ field: "created_at", value: asOf, operator: "lte" },
	];

	const payouts: StoredSplitPayout[] = [];
	let cursor: { createdAt: Date; id: string } | null = null;
	for (;;) {
		const where: Where[] = [...baseWhere];
		if (cursor) {
			where.push(
				{ field: "created_at", value: cursor.createdAt, operator: "gte" },
				{
					field: "created_at",
					value: cursor.createdAt,
					operator: "gt",
					connector: "OR",
				},
				{ field: "id", value: cursor.id, operator: "gt", connector: "OR" },
			);
		}
		const rows = await currentAdapter.findMany({
			model: PAYOUTS_MODEL,
			where,
			limit: FULL_DRAIN_BATCH,
			sortBy: { field: "created_at", direction: "asc" },
		});
		const parsed = payoutRowListSchema.parse(rows);
		payouts.push(...parsed);
		if (parsed.length < FULL_DRAIN_BATCH) return payouts;
		const last = parsed[parsed.length - 1];
		if (!last) return payouts;
		cursor = { createdAt: new Date(last.createdAt), id: last.id };
	}
};

export interface FindStaleSplitPayoutsInput {
	status: "pending" | "processing";
	createdBefore: Date;
	limit?: number;
}

export const findStaleSplitPayouts = async (
	adapter: DBTransactionAdapter,
	input: FindStaleSplitPayoutsInput,
): Promise<StoredSplitPayout[]> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const limit = resolvePageLimit(input.limit);
	const rows = await currentAdapter.findMany({
		model: PAYOUTS_MODEL,
		where: [
			{ field: "status", value: input.status },
			{ field: "created_at", value: input.createdBefore, operator: "lte" },
		],
		limit,
		sortBy: { field: "created_at", direction: "asc" },
	});
	return payoutRowListSchema.parse(rows);
};
