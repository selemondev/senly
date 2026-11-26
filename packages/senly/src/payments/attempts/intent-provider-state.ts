import type { PaymentError } from "@senly/errors/types";
import * as z from "zod";

import { lastErrorSchema } from "@/core/schemas/versions/2026-11-26/api/payment-intent.schema";
import { PUBLISHED_PROVIDER } from "@/core/schemas/versions/2026-11-26/api/published-provider";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
} from "@/core/types/context";
import { type JsonValue, jsonValueSchema } from "@/core/utils/metadata";

const INTERNAL_ATTEMPT_RAW_KEYS = new Set([
	"initiation_attempt",
	"initiation_not_before",
	"held_provider_reference",
]);

const jsonObjectSchema = z.record(z.string(), jsonValueSchema).catch({});
const nonEmptyString = z.string().min(1).optional().catch(undefined);
const heldReferenceSchema = z
	.object({
		held_provider_reference: nonEmptyString,
	})
	.catch({});

type JsonObject = Record<string, JsonValue>;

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
		| Pick<PaymentAttemptRecord, "raw" | "flow" | "provider_reference">
		| undefined,
): JsonObject | null => {
	if (!attempt) return null;
	const result: JsonObject = {};
	if (attempt.raw !== null && attempt.raw !== undefined) {
		const parsed = jsonObjectSchema.parse(attempt.raw);
		for (const [key, value] of Object.entries(parsed)) {
			if (INTERNAL_ATTEMPT_RAW_KEYS.has(key)) continue;
			result[key] = value;
		}
	}
	if (attempt.flow === "PUSH_PROMPT" && !("checkout_request_id" in result)) {
		const reference = attemptProviderTransactionId(attempt);
		if (reference !== null) {
			result.checkout_request_id = reference;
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
	provider: string;
	phone_number: string;
	provider_transaction_id: string | null;
	provider_metadata: JsonObject | null;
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
		provider: attempt?.provider ?? payer?.provider ?? PUBLISHED_PROVIDER,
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
): Promise<string> =>
	(await reader.findPaymentIntentPayer(intentId))?.provider ??
	PUBLISHED_PROVIDER;
