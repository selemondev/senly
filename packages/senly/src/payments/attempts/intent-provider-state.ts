import { ApiError } from "@senly/errors";
import type { PaymentError } from "@senly/errors/types";
import * as z from "zod";

import { publishedPromptMetadata } from "@/core/providers/published-provider";
import { lastErrorSchema } from "@/core/schemas/versions/2026-11-26/api/payment-intent.schema";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
} from "@/core/types/context";
import { jsonValueSchema, type Metadata } from "@/core/utils/metadata";

export const INTERNAL_ATTEMPT_RAW_KEYS: ReadonlySet<string> = new Set([
	"initiation_attempt",
	"initiation_not_before",
	"held_provider_reference",
	"configured_charge",
	"charge_delivery",
]);

export const chargeEnvelope = z.object({ configured_charge: z.string() });
export function isConfiguredCharge(attempt: Pick<PaymentAttemptRecord, "raw">) {
	return chargeEnvelope.safeParse(attempt.raw).success;
}
const pendingCharge = chargeEnvelope.extend({
	charge_delivery: z.string(),
});

export function chargeDelivery(attempt: PaymentAttemptRecord) {
	return pendingCharge.safeParse(attempt.raw).data?.charge_delivery;
}

export interface ChargeCheck {
	delivery?: string;
	providerReference?: string;
}

export function closedChargeSchedule(
	attempt: PaymentAttemptRecord,
	at: Date,
	check?: ChargeCheck,
) {
	const delivery = chargeDelivery(attempt);
	const reference = check?.providerReference;
	if (
		reference &&
		attempt.provider_reference &&
		attempt.provider_reference !== reference
	)
		throw new ApiError(
			"The verified payment belongs to a different checkout.",
			"INVALID_STATUS_TRANSITION",
			409,
		);
	const verified =
		reference && !attempt.provider_reference
			? { provider_reference: reference }
			: {};
	if (
		!delivery ||
		delivery === check?.delivery ||
		attempt.receipt_id ||
		attempt.payer_removed_at
	)
		return { ...verified, next_check_at: null };
	return { ...verified, next_check_at: at, reconciliation_required_at: at };
}
const jsonObjectSchema = z.record(z.string(), jsonValueSchema).catch({});
const nonEmptyString = z.string().min(1).optional().catch(undefined);
const heldReferenceSchema = z
	.object({
		held_provider_reference: nonEmptyString,
	})
	.catch({});

export const attemptProviderTransactionId = (
	attempt: Pick<PaymentAttemptRecord, "provider_reference" | "raw"> | undefined,
): string | null => {
	if (!attempt) return null;
	return (
		attempt.provider_reference ??
		heldReferenceSchema.parse(attempt.raw).held_provider_reference ??
		null
	);
};

export const attemptProviderMetadata = (
	attempt:
		| Pick<
				PaymentAttemptRecord,
				"raw" | "provider" | "flow" | "provider_reference"
		  >
		| undefined,
): Metadata | null => {
	if (!attempt) return null;
	if (isConfiguredCharge(attempt)) return null;
	const result = publishedPromptMetadata(
		attempt,
		attemptProviderTransactionId(attempt),
	);
	if (attempt.raw !== null && attempt.raw !== undefined) {
		const parsed = jsonObjectSchema.parse(attempt.raw);
		for (const [key, value] of Object.entries(parsed)) {
			if (INTERNAL_ATTEMPT_RAW_KEYS.has(key)) continue;
			result[key] = value;
		}
	}
	return Object.keys(result).length === 0 ? null : result;
};

export const attemptLastError = (
	attempt: Pick<PaymentAttemptRecord, "last_error"> | undefined,
): PaymentError | null => {
	if (
		!attempt ||
		attempt.last_error === null ||
		attempt.last_error === undefined
	) {
		return null;
	}
	const parsed = lastErrorSchema.safeParse(attempt.last_error);
	if (parsed.success) {
		// SAFETY: lastErrorSchema matches PaymentError's persisted JSON shape.
		return parsed.data as PaymentError;
	}
	// SAFETY: payment_attempts.last_error is persisted only by Senly error writers.
	return attempt.last_error as PaymentError;
};

export type IntentProviderState = {
	attempt: PaymentAttemptRecord | null;
	provider: string | null;
	phone_number: string;
	provider_transaction_id: string | null;
	provider_metadata: Metadata | null;
	last_error: PaymentError | null;
};

type StateReader = Pick<
	InternalAdapter,
	"findLatestPaymentAttempts" | "findPaymentIntentPayer"
>;

export const readIntentProviderState = async (
	reader: StateReader,
	intentId: string,
): Promise<IntentProviderState> => {
	const [attempts, payer] = await Promise.all([
		reader.findLatestPaymentAttempts([intentId]),
		reader.findPaymentIntentPayer(intentId),
	]);
	const attempt = attempts.get(intentId) ?? null;
	return {
		attempt,
		provider: attempt?.provider ?? payer?.provider ?? null,
		phone_number:
			payer?.phone_number ??
			(attempt?.payer_type === "phone" ? attempt.payer_identifier : null) ??
			"",
		provider_transaction_id: attemptProviderTransactionId(attempt ?? undefined),
		provider_metadata: attemptProviderMetadata(attempt ?? undefined),
		last_error: attemptLastError(attempt ?? undefined),
	};
};

export const providerOfIntent = async (
	reader: Pick<InternalAdapter, "findPaymentIntentPayer">,
	intentId: string,
): Promise<string | null> =>
	(await reader.findPaymentIntentPayer(intentId))?.provider ?? null;

export function requireIntentProvider(provider: string | null): string {
	if (!provider?.trim())
		throw new ApiError(
			"The payment has no recorded provider.",
			"PAYMENT_METHOD_INACTIVE",
			409,
		);
	return provider;
}
