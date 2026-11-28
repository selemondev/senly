import type { PaymentError } from "@senly/errors/types";
import * as z from "zod";

import { phoneNumberOfPayer } from "@/core/payments/payer-identifier";
import { lastErrorSchema } from "@/core/schemas/versions/2026-11-26/api/payment-intent.schema";
import {
	PUBLISHED_PROVIDER,
	publishedProviderSchema,
} from "@/core/schemas/versions/2026-11-26/api/published-provider";
import type { PaymentAttemptRecord } from "@/core/types/context";
import type { DbPaymentIntent } from "@/core/types/db/schema/db";
import {
	type JsonValue,
	jsonValueSchema,
	type Metadata,
} from "@/core/utils/metadata";

const INTENT_PHONE_KEY = "_senly_phone_number";
const INTENT_PROVIDER_KEY = "_senly_provider";

const INTERNAL_ATTEMPT_RAW_KEYS = new Set([
	"initiation_attempt",
	"initiation_not_before",
	"held_provider_reference",
]);

const jsonObjectSchema = z.record(z.string(), jsonValueSchema).catch({});
const nonEmptyString = z.string().min(1).optional().catch(undefined);

const internalMetadataSchema = z
	.object({
		[INTENT_PHONE_KEY]: nonEmptyString,
		[INTENT_PROVIDER_KEY]: nonEmptyString,
	})
	.catch({});

const heldReferenceSchema = z
	.object({
		held_provider_reference: nonEmptyString,
	})
	.catch({});

type RawIntentMetadata = DbPaymentIntent["metadata"];
type JsonObject = Record<string, JsonValue>;

export const storedIntentPhone = (metadata: RawIntentMetadata): string | null =>
	internalMetadataSchema.parse(metadata)[INTENT_PHONE_KEY] ?? null;

export const storedIntentProvider = (
	metadata: RawIntentMetadata,
): string | null =>
	internalMetadataSchema.parse(metadata)[INTENT_PROVIDER_KEY] ?? null;

export const withIntentPayerMetadata = (
	metadata: Metadata | null | undefined,
	payer: { phoneNumber?: string; provider?: string },
): Metadata => {
	const base: Metadata = { ...jsonObjectSchema.parse(metadata ?? {}) };
	if (payer.phoneNumber !== undefined) {
		base[INTENT_PHONE_KEY] = payer.phoneNumber;
	}
	if (payer.provider !== undefined) {
		base[INTENT_PROVIDER_KEY] = payer.provider;
	}
	return base;
};

export const mergeIntentUserMetadata = (
	existing: RawIntentMetadata,
	next: Metadata,
): Metadata => {
	const prior = internalMetadataSchema.parse(existing);
	const merged: Metadata = stripIntentInternalMetadata(next);
	if (prior[INTENT_PHONE_KEY] !== undefined) {
		merged[INTENT_PHONE_KEY] = prior[INTENT_PHONE_KEY];
	}
	if (prior[INTENT_PROVIDER_KEY] !== undefined) {
		merged[INTENT_PROVIDER_KEY] = prior[INTENT_PROVIDER_KEY];
	}
	return merged;
};

export const stripIntentInternalMetadata = (
	metadata: RawIntentMetadata,
): Metadata => {
	const parsed = jsonObjectSchema.parse(metadata ?? {});
	const result: Metadata = {};
	for (const [key, value] of Object.entries(parsed)) {
		if (key === INTENT_PHONE_KEY || key === INTENT_PROVIDER_KEY) continue;
		result[key] = value;
	}
	return result;
};

export const callerIntentMetadata = (metadata: Metadata): Metadata => {
	const result: Metadata = {};
	for (const [key, value] of Object.entries(metadata)) {
		if (key.startsWith("_senly_")) continue;
		if (key === "kind" && value === "x402") continue;
		result[key] = value;
	}
	return result;
};

export {
	attemptLastError,
	attemptProviderMetadata,
	attemptProviderTransactionId,
} from "@/core/payments/attempts/intent-provider-state";

export const mergeAttemptRawWithProviderMetadata = (
	existingRaw: PaymentAttemptRecord["raw"],
	providerMetadata: PaymentAttemptRecord["raw"],
): Metadata => {
	const preserved: Metadata = {};
	for (const [key, value] of Object.entries(
		jsonObjectSchema.parse(existingRaw),
	)) {
		if (INTERNAL_ATTEMPT_RAW_KEYS.has(key)) {
			preserved[key] = value;
		}
	}
	return {
		...preserved,
		...jsonObjectSchema.parse(providerMetadata),
	};
};

export const resolvedIntentPhone = (
	metadata: RawIntentMetadata,
	attempt:
		| Pick<PaymentAttemptRecord, "payer_type" | "payer_identifier">
		| undefined,
): string =>
	storedIntentPhone(metadata) ??
	(attempt ? phoneNumberOfPayer(attempt) : null) ??
	"";

export const resolvedIntentProvider = (
	metadata: RawIntentMetadata,
	attempt: Pick<PaymentAttemptRecord, "provider"> | undefined,
): typeof PUBLISHED_PROVIDER =>
	publishedProviderSchema
		.catch(PUBLISHED_PROVIDER)
		.parse(attempt?.provider ?? storedIntentProvider(metadata));
