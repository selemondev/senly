import { PaymentIntentStatus } from "@senly/shared";
import * as z from "zod";

import { now } from "@/core/context/clock";
import { isBalanceFundingIntent } from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix, toUnix } from "@/core/db/utils";
import type {
	PaymentReceiptCandidateAttempt,
	PaymentReceiptPayerClaim,
	PaymentReceiptResolution,
	PaymentReceiptScreening,
	PaymentReceiptSuggestedMatches,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	DbPaymentAttempt,
	DbPaymentIntent,
	DbPaymentReceipt,
} from "@/core/types/db/schema/db";
import type { Metadata } from "@/core/utils/metadata";

import { listUncanceledReceiptAllocations } from "./receipt-allocations";

export const RECEIPT_UNRESOLVED_BANNER_MS = 7 * 86_400_000;
export const RECEIPT_SUGGESTED_LATE_WINDOW_MS = 7 * 86_400_000;
export const RECEIPT_SUGGESTED_SHORT_MAX_MAJOR = 50n;
export const RECEIPT_SUGGESTED_MATCH_LIMIT = 5;

const LIVE_ATTEMPT_STATUSES = new Set([
	"STARTED",
	"PENDING",
	"OUTCOME_UNKNOWN",
]);

const RELEASED_ATTEMPT_STATUSES = new Set(["FAILED", "SUPERSEDED"]);

const REVIEWABLE_RECEIPT_STATUSES = new Set(["UNMATCHED", "NEEDS_REVIEW"]);

const BLOCKED_SCREENING_REASONS = new Set([
	"screening_failed",
	"screening_blocked",
	"sanctioned",
]);

const rawRecordSchema = z.record(z.string(), z.unknown()).catch({});

const rawScreeningSchema = z
	.object({
		status: z.string().optional(),
		result: z.string().optional(),
		blocked: z.boolean().optional(),
		reason: z.string().nullable().optional(),
		provider: z.string().nullable().optional(),
		checked_at: z.union([z.number(), z.string()]).nullable().optional(),
	})
	.passthrough();

const rawResolutionSchema = z
	.object({
		action: z.enum(["apply_to_attempt", "credit_customer", "ignore"]),
		actor: z.string(),
		note: z.string(),
		resolved_at: z.number().int(),
		payment_attempt_id: z.string().nullable().optional(),
		customer_id: z.string().nullable().optional(),
		override_screening: z.boolean().optional(),
		confirm_competing_hints: z.boolean().optional(),
		transfer_predates_attempt: z.boolean().optional(),
	})
	.passthrough();

const finiteNumberSchema = z.number().finite();
const integerStringSchema = z.string().regex(/^-?\d+$/);
const bigintValueSchema = z.bigint();
const safeIntSchema = z.number().int().safe();
const nonEmptyStringSchema = z.string();

const parseUnixSeconds = (
	value: number | string | null | undefined,
): number | null => {
	if (value === null || value === undefined) return null;
	const asNum = finiteNumberSchema.safeParse(value);
	if (asNum.success) {
		return asNum.data > 1e12
			? Math.floor(asNum.data / 1000)
			: Math.floor(asNum.data);
	}
	const asStr = nonEmptyStringSchema.safeParse(value);
	if (asStr.success) {
		const parsed = Date.parse(asStr.data);
		return Number.isNaN(parsed) ? null : Math.floor(parsed / 1000);
	}
	return null;
};

type BigIntCandidate = bigint | number | string | null | undefined;

const parseBigInt = (value: BigIntCandidate): bigint => {
	const asBig = bigintValueSchema.safeParse(value);
	if (asBig.success) return asBig.data;
	const asInt = safeIntSchema.safeParse(value);
	if (asInt.success) return BigInt(asInt.data);
	const asStr = nonEmptyStringSchema.safeParse(value);
	if (asStr.success) {
		const trimmed = asStr.data.trim();
		if (integerStringSchema.safeParse(trimmed).success) return BigInt(trimmed);
	}
	return 0n;
};

export const formatAssetUnits = (
	units: bigint,
	decimals: number,
	minFractionDigits = 2,
): string => {
	const negative = units < 0n;
	const abs = negative ? -units : units;
	const safeDecimals = Math.max(0, Math.trunc(decimals));
	if (safeDecimals === 0) return `${negative ? "-" : ""}${abs.toString()}`;
	const divisor = 10n ** BigInt(safeDecimals);
	const whole = abs / divisor;
	const fracPadded = (abs % divisor).toString().padStart(safeDecimals, "0");
	const minDigits = Math.min(safeDecimals, Math.max(0, minFractionDigits));
	let trimmed = fracPadded.replace(/0+$/, "");
	if (trimmed.length < minDigits) {
		trimmed = fracPadded.slice(0, minDigits);
	}
	const body =
		trimmed.length === 0 ? whole.toString() : `${whole.toString()}.${trimmed}`;
	return negative ? `-${body}` : body;
};

export type ReceiptReviewSource = Pick<
	DbPaymentReceipt,
	| "id"
	| "provider"
	| "network"
	| "currency"
	| "asset_id"
	| "asset_amount"
	| "amount"
	| "status"
	| "provider_transaction_id"
	| "external_reference"
	| "payer_type"
	| "payer_identifier"
	| "payer_hash"
	| "normalized_payer_phone_number"
	| "review_reason"
	| "occurred_at"
	| "raw_payload"
	| "raw"
>;

export const asReceiptReviewSource = (
	row: DbPaymentReceipt,
): ReceiptReviewSource =>
	// SAFETY: payment_receipts rows returned by adapter operations contain every ReceiptReviewSource column.
	row as ReceiptReviewSource;

export const extractReceiptScreening = (
	receipt: Pick<ReceiptReviewSource, "review_reason" | "raw_payload" | "raw">,
): PaymentReceiptScreening | null => {
	const rawPayload = rawRecordSchema.parse(receipt.raw_payload);
	const rawExtra = rawRecordSchema.parse(receipt.raw);
	const candidate = rawPayload.screening ?? rawExtra.screening;
	const parsed = rawScreeningSchema.safeParse(candidate);
	if (parsed.success) {
		const rawStatus = (
			parsed.data.status ??
			parsed.data.result ??
			""
		).toLowerCase();
		const status: PaymentReceiptScreening["status"] =
			parsed.data.blocked === true ||
			rawStatus === "blocked" ||
			rawStatus === "failed" ||
			rawStatus === "sanctioned"
				? "blocked"
				: rawStatus === "flagged" || rawStatus === "review"
					? "flagged"
					: rawStatus === "clear" ||
						  rawStatus === "passed" ||
						  rawStatus === "ok"
						? "clear"
						: "unknown";
		return {
			status,
			reason: parsed.data.reason ?? null,
			provider: parsed.data.provider ?? null,
			checked_at: parseUnixSeconds(parsed.data.checked_at),
		};
	}
	const reviewReason = receipt.review_reason?.toLowerCase() ?? null;
	if (reviewReason && BLOCKED_SCREENING_REASONS.has(reviewReason)) {
		return {
			status: "blocked",
			reason: receipt.review_reason,
			provider: null,
			checked_at: null,
		};
	}
	return null;
};

export const isReceiptScreeningBlocked = (
	receipt: Pick<ReceiptReviewSource, "review_reason" | "raw_payload" | "raw">,
): boolean => {
	const screening = extractReceiptScreening(receipt);
	return screening?.status === "blocked";
};

export const extractReceiptResolution = (
	receipt: Pick<ReceiptReviewSource, "raw_payload" | "raw">,
): PaymentReceiptResolution | null => {
	const rawPayload = rawRecordSchema.parse(receipt.raw_payload);
	const rawExtra = rawRecordSchema.parse(receipt.raw);
	const candidate = rawPayload.resolution ?? rawExtra.resolution;
	const parsed = rawResolutionSchema.safeParse(candidate);
	if (!parsed.success) return null;
	const resolution: PaymentReceiptResolution = {
		action: parsed.data.action,
		actor: parsed.data.actor,
		note: parsed.data.note,
		resolved_at: parsed.data.resolved_at,
		payment_attempt_id: parsed.data.payment_attempt_id
			? addPrefix(
					"payment_attempts",
					stripPrefix(parsed.data.payment_attempt_id),
				)
			: null,
		customer_id: parsed.data.customer_id
			? addPrefix("customers", stripPrefix(parsed.data.customer_id))
			: null,
	};
	if (parsed.data.override_screening !== undefined) {
		resolution.override_screening = parsed.data.override_screening;
	}
	if (parsed.data.confirm_competing_hints !== undefined) {
		resolution.confirm_competing_hints = parsed.data.confirm_competing_hints;
	}
	if (parsed.data.transfer_predates_attempt !== undefined) {
		resolution.transfer_predates_attempt =
			parsed.data.transfer_predates_attempt;
	}
	return resolution;
};

export const isReceiptReviewableStatus = (status: string): boolean =>
	REVIEWABLE_RECEIPT_STATUSES.has(status);

export const isReceiptUnresolvedOver7Days = (
	receipt: Pick<ReceiptReviewSource, "status" | "occurred_at">,
	referenceNow: Date = now(),
): boolean =>
	isReceiptReviewableStatus(receipt.status) &&
	referenceNow.getTime() - receipt.occurred_at.getTime() >=
		RECEIPT_UNRESOLVED_BANNER_MS;

export const receiptHintReferences = (
	receipt: Pick<
		ReceiptReviewSource,
		"provider_transaction_id" | "external_reference" | "raw_payload" | "raw"
	>,
): ReadonlySet<string> => {
	const refs = new Set<string>();
	const add = (value: ReturnType<typeof rawRecordSchema.parse>[string]) => {
		const parsed = nonEmptyStringSchema.safeParse(value);
		if (!parsed.success) return;
		const trimmed = parsed.data.trim();
		if (trimmed === "") return;
		refs.add(trimmed.toLowerCase());
		const colonIdx = trimmed.indexOf(":");
		if (colonIdx > 0) {
			const prefix = trimmed.slice(0, colonIdx).trim();
			if (prefix !== "") refs.add(prefix.toLowerCase());
		}
	};
	add(receipt.provider_transaction_id);
	add(receipt.external_reference);
	for (const source of [receipt.raw_payload, receipt.raw]) {
		const record = rawRecordSchema.parse(source);
		add(record.transaction);
		add(record.transaction_id);
		add(record.tx_hash);
		add(record.receipt);
	}
	return refs;
};

export type PayerCanonicalizer = (
	network: string,
	value: string,
) => string | null;

export const registryPayerCanonicalizer =
	(
		registry: PaymentContext["paymentRegistry"] | undefined,
	): PayerCanonicalizer =>
	(network, value) => {
		const collect = registry?.router().byNetwork(network)?.adapter.collect;
		if (collect !== undefined) return collect.normalizePayer(network, value);
		const trimmed = value.trim();
		return trimmed === "" ? null : trimmed.toLowerCase();
	};

const attemptPayerClaim = (
	attempt: DbPaymentAttempt,
	receipt: Pick<ReceiptReviewSource, "network" | "payer_identifier">,
	canonicalPayer: PayerCanonicalizer,
): PaymentReceiptPayerClaim => {
	if (!attempt.claimed_payer || !receipt.payer_identifier) return "none";
	const claim = canonicalPayer(attempt.network, attempt.claimed_payer);
	const sender = canonicalPayer(receipt.network, receipt.payer_identifier);
	return claim !== null && claim === sender ? "claimed" : "none";
};

const shortfallForAttempt = (
	attempt: DbPaymentAttempt,
	receiptUnits: bigint,
): bigint => {
	const attemptUnits = parseBigInt(attempt.asset_amount);
	const offsetUnits = parseBigInt(attempt.asset_offset);
	const receivedUnits = parseBigInt(attempt.asset_amount_received);
	const expectedUnits =
		attemptUnits > offsetUnits ? attemptUnits - offsetUnits : attemptUnits;
	const remainingExpected =
		expectedUnits > receivedUnits ? expectedUnits - receivedUnits : 0n;
	if (remainingExpected > receiptUnits) {
		return remainingExpected - receiptUnits;
	}
	const remainingReserved =
		attemptUnits > receivedUnits ? attemptUnits - receivedUnits : 0n;
	return remainingReserved > receiptUnits
		? remainingReserved - receiptUnits
		: 0n;
};

const toCandidateAttempt = (
	attempt: DbPaymentAttempt,
	intent: DbPaymentIntent | undefined,
	receipt: ReceiptReviewSource,
	receiptUnits: bigint,
	canonicalPayer: PayerCanonicalizer,
): PaymentReceiptCandidateAttempt => {
	const shortfall = shortfallForAttempt(attempt, receiptUnits);
	return {
		attempt_id: addPrefix("payment_attempts", attempt.id),
		payment_intent_id: addPrefix("payment_intents", attempt.payment_intent_id),
		customer_id: intent?.customer_id
			? addPrefix("customers", intent.customer_id)
			: null,
		invoice_id: intent?.invoice_id
			? addPrefix("invoices", intent.invoice_id)
			: null,
		status: attempt.status,
		flow: attempt.flow,
		amount: Number(attempt.amount),
		currency: attempt.currency,
		asset_id: attempt.asset_id,
		asset_symbol: attempt.asset_symbol,
		asset_decimals: attempt.asset_decimals,
		asset_amount: String(attempt.asset_amount),
		asset_amount_received: String(attempt.asset_amount_received),
		shortfall_base_units: shortfall.toString(),
		shortfall_display:
			shortfall > 0n
				? formatAssetUnits(shortfall, attempt.asset_decimals)
				: null,
		hint_reference: attempt.hint_reference ?? null,
		payer_identifier: attempt.payer_identifier ?? null,
		payer_matches_sender: attemptPayerClaim(attempt, receipt, canonicalPayer),
		predates_attempt:
			receipt.occurred_at.getTime() < attempt.created_at.getTime(),
		created_at: toUnix(attempt.created_at) ?? 0,
		expires_at: toUnix(attempt.expires_at),
	};
};

const loadIntentsMap = async (
	adapter: DBAdapter,
	attempts: readonly DbPaymentAttempt[],
): Promise<Map<string, DbPaymentIntent>> => {
	const intentIds = [
		...new Set(attempts.map((attempt) => attempt.payment_intent_id)),
	];
	if (intentIds.length === 0) return new Map();
	const rows = await getAdapterOperations(adapter).findMany(
		"payment_intents",
		[{ field: "id", value: intentIds, operator: "in" }],
		{ limit: intentIds.length },
	);
	return new Map(rows.map((row) => [row.id, row]));
};

export const findHintingAttempts = async (
	adapter: DBAdapter,
	receipt: ReceiptReviewSource,
	canonicalPayer: PayerCanonicalizer,
): Promise<PaymentReceiptCandidateAttempt[]> => {
	const refs = receiptHintReferences(receipt);
	if (refs.size === 0) return [];
	const ops = getAdapterOperations(adapter);
	const rows = await ops.findAll("payment_attempts", [
		{ field: "provider", value: receipt.provider },
		{ field: "network", value: receipt.network },
		{ field: "hint_reference", value: null, operator: "ne" },
	]);
	const matching = rows.filter((attempt) => {
		const hint = attempt.hint_reference?.trim().toLowerCase();
		if (!hint) return false;
		if (refs.has(hint)) return true;
		const colonIdx = hint.indexOf(":");
		return colonIdx > 0 && refs.has(hint.slice(0, colonIdx).trim());
	});
	if (matching.length === 0) return [];
	const intents = await loadIntentsMap(adapter, matching);
	const receiptUnits = parseBigInt(receipt.asset_amount);
	return matching
		.sort(
			(a, b) =>
				b.created_at.getTime() - a.created_at.getTime() ||
				(a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
		)
		.map((attempt) =>
			toCandidateAttempt(
				attempt,
				intents.get(attempt.payment_intent_id),
				receipt,
				receiptUnits,
				canonicalPayer,
			),
		);
};

export const findSuggestedMatches = async (
	adapter: DBAdapter,
	receipt: ReceiptReviewSource,
	canonicalPayer: PayerCanonicalizer,
	referenceNow: Date = now(),
): Promise<PaymentReceiptSuggestedMatches> => {
	const ops = getAdapterOperations(adapter);
	const cutoff = new Date(
		Math.min(referenceNow.getTime(), receipt.occurred_at.getTime()) -
			RECEIPT_SUGGESTED_LATE_WINDOW_MS,
	);
	const attempts = await ops.findAll("payment_attempts", [
		{ field: "provider", value: receipt.provider },
		{ field: "network", value: receipt.network },
		{ field: "asset_id", value: receipt.asset_id },
		{
			field: "status",
			value: [...LIVE_ATTEMPT_STATUSES, ...RELEASED_ATTEMPT_STATUSES],
			operator: "in",
		},
	]);
	if (attempts.length === 0) return { late: [], short: [] };
	const intents = await loadIntentsMap(adapter, attempts);
	const receiptUnits = parseBigInt(receipt.asset_amount);
	const openAttempts = attempts.filter((attempt) => {
		const intent = intents.get(attempt.payment_intent_id);
		if (!intent) return false;
		if (
			intent.status === PaymentIntentStatus.SUCCEEDED ||
			intent.status === PaymentIntentStatus.CANCELED
		) {
			return false;
		}
		return attempt.currency === receipt.currency;
	});

	const lateCutoffMs =
		referenceNow.getTime() - RECEIPT_SUGGESTED_LATE_WINDOW_MS;
	const lateCandidates = openAttempts
		.filter((attempt) => {
			if (!RELEASED_ATTEMPT_STATUSES.has(attempt.status)) return false;
			const releasedAt = attempt.expires_at ?? attempt.updated_at;
			return releasedAt.getTime() >= Math.min(lateCutoffMs, cutoff.getTime());
		})
		.map((attempt) => {
			const attemptUnits = parseBigInt(attempt.asset_amount);
			const offsetUnits = parseBigInt(attempt.asset_offset);
			const expectedUnits =
				attemptUnits > offsetUnits ? attemptUnits - offsetUnits : attemptUnits;
			const exactMatch =
				attemptUnits === receiptUnits || expectedUnits === receiptUnits;
			const diff =
				expectedUnits >= receiptUnits
					? expectedUnits - receiptUnits
					: receiptUnits - expectedUnits;
			const releasedMs = (attempt.expires_at ?? attempt.updated_at).getTime();
			return { attempt, exactMatch, diff, releasedMs };
		})
		.sort((a, b) => {
			if (a.exactMatch !== b.exactMatch) return a.exactMatch ? -1 : 1;
			if (a.diff !== b.diff) return a.diff < b.diff ? -1 : 1;
			return b.releasedMs - a.releasedMs;
		})
		.slice(0, RECEIPT_SUGGESTED_MATCH_LIMIT)
		.map(({ attempt }) =>
			toCandidateAttempt(
				attempt,
				intents.get(attempt.payment_intent_id),
				receipt,
				receiptUnits,
				canonicalPayer,
			),
		);

	const shortCandidates = openAttempts
		.filter((attempt) => {
			const isLive = LIVE_ATTEMPT_STATUSES.has(attempt.status);
			const isRecent =
				attempt.created_at.getTime() >= lateCutoffMs ||
				attempt.updated_at.getTime() >= lateCutoffMs;
			if (!isLive && !isRecent) return false;
			const shortfall = shortfallForAttempt(attempt, receiptUnits);
			if (shortfall <= 0n) return false;
			const maxShortfall =
				RECEIPT_SUGGESTED_SHORT_MAX_MAJOR *
				10n ** BigInt(Math.max(0, attempt.asset_decimals));
			return shortfall <= maxShortfall;
		})
		.map((attempt) => ({
			attempt,
			isLive: LIVE_ATTEMPT_STATUSES.has(attempt.status),
			shortfall: shortfallForAttempt(attempt, receiptUnits),
		}))
		.sort((a, b) => {
			if (a.isLive !== b.isLive) return a.isLive ? -1 : 1;
			if (a.shortfall !== b.shortfall)
				return a.shortfall < b.shortfall ? -1 : 1;
			return b.attempt.created_at.getTime() - a.attempt.created_at.getTime();
		})
		.slice(0, RECEIPT_SUGGESTED_MATCH_LIMIT)
		.map(({ attempt }) =>
			toCandidateAttempt(
				attempt,
				intents.get(attempt.payment_intent_id),
				receipt,
				receiptUnits,
				canonicalPayer,
			),
		);

	return {
		late: lateCandidates,
		short: shortCandidates,
	};
};

export const canReassignReceiptCredit = async (
	adapter: DBAdapter,
	receipt: Pick<ReceiptReviewSource, "id" | "status">,
): Promise<boolean> => {
	if (receipt.status !== "SETTLED") return false;
	const activeAllocations = await listUncanceledReceiptAllocations(
		adapter,
		receipt.id,
	);
	if (activeAllocations.length === 0) return false;
	const intentIds = [
		...new Set(activeAllocations.map((row) => row.payment_intent_id)),
	];
	const intents = await getAdapterOperations(adapter).findMany(
		"payment_intents",
		[{ field: "id", value: intentIds, operator: "in" }],
		{ limit: intentIds.length },
	);
	return intents.some((intent) =>
		isBalanceFundingIntent({
			// SAFETY: payment_intents.metadata is persisted as a Metadata JSON object or null.
			metadata: intent.metadata as Metadata | null,
		}),
	);
};

export interface PaymentReceiptReviewContext {
	screening: PaymentReceiptScreening | null;
	resolution: PaymentReceiptResolution | null;
	hintingAttempts: PaymentReceiptCandidateAttempt[];
	suggestedMatches: PaymentReceiptSuggestedMatches;
	unresolvedOver7Days: boolean;
	canReassignCredit: boolean;
}

export const readPaymentReceiptReviewContext = async (
	adapter: DBAdapter,
	receipt: ReceiptReviewSource,
	canonicalPayer: PayerCanonicalizer,
	referenceNow: Date = now(),
): Promise<PaymentReceiptReviewContext> => {
	const [hintingAttempts, suggestedMatches, reassignable] = await Promise.all([
		findHintingAttempts(adapter, receipt, canonicalPayer),
		findSuggestedMatches(adapter, receipt, canonicalPayer, referenceNow),
		canReassignReceiptCredit(adapter, receipt),
	]);
	return {
		screening: extractReceiptScreening(receipt),
		resolution: extractReceiptResolution(receipt),
		hintingAttempts,
		suggestedMatches,
		unresolvedOver7Days: isReceiptUnresolvedOver7Days(receipt, referenceNow),
		canReassignCredit: reassignable,
	};
};
