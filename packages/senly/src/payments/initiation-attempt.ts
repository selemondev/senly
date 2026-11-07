import { randomUUID } from "node:crypto";

import * as z from "zod";

import type { PaymentIntentResponse } from "@/core/schemas";

type IntentMetadata = Pick<PaymentIntentResponse, "provider_metadata">;

const initiationMetadataSchema = z
	.looseObject({
		initiation_attempt: z.string().min(1).optional().catch(undefined),
		initiation_sent_attempt: z.string().nullable().optional().catch(undefined),
		prompt_attempt: z.string().nullable().optional().catch(undefined),
		prompt_sent_at: z.string().optional().catch(undefined),
		initiation_outcome: z.string().optional().catch(undefined),
		earlier_checkout_request_ids: z
			.array(z.string())
			.optional()
			.catch(undefined),
	})
	.catch({});

const providerMetadataSchema = z.record(z.string(), z.unknown()).catch({});

export const providerMetadataRecord = (intent: IntentMetadata) =>
	providerMetadataSchema.parse(intent.provider_metadata ?? {});

export const initiationAttempt = (intent: IntentMetadata) =>
	initiationMetadataSchema.parse(intent.provider_metadata).initiation_attempt;

export const withNewInitiationAttempt = (intent: IntentMetadata) => ({
	...initiationMetadataSchema.parse(intent.provider_metadata),
	initiation_attempt: randomUUID(),
});

export type StkAttemptState =
	| "prompt_stored"
	| "sent_without_prompt"
	| "not_sent";

export const stkAttemptState = (
	intent: Pick<
		PaymentIntentResponse,
		"provider_metadata" | "provider_transaction_id"
	>,
	attempt: string | undefined,
): StkAttemptState => {
	const metadata = initiationMetadataSchema.parse(intent.provider_metadata);
	const key = attempt ?? null;
	if (
		intent.provider_transaction_id &&
		metadata.prompt_sent_at !== undefined &&
		(metadata.prompt_attempt ?? null) === key
	) {
		return "prompt_stored";
	}
	if (
		metadata.initiation_sent_attempt !== undefined &&
		metadata.initiation_sent_attempt === key
	) {
		return "sent_without_prompt";
	}
	return "not_sent";
};

export const claimedInitiationMetadata = (
	intent: Pick<
		PaymentIntentResponse,
		"status" | "provider_metadata" | "provider_transaction_id"
	>,
	attempt: string | undefined,
	sentAt: Date,
) =>
	intent.status === "PROCESSING" &&
	initiationAttempt(intent) === attempt &&
	stkAttemptState(intent, attempt) === "not_sent"
		? {
				...providerMetadataRecord(intent),
				initiation_sent_attempt: attempt ?? null,
				initiation_sent_at: sentAt.toISOString(),
			}
		: null;

export const earlierCheckoutRequestIds = (intent: IntentMetadata) =>
	initiationMetadataSchema.parse(intent.provider_metadata)
		.earlier_checkout_request_ids ?? [];

export const awaitsUnrecordedStkPrompt = (
	intent: Pick<
		PaymentIntentResponse,
		"provider_metadata" | "provider_transaction_id"
	>,
) =>
	stkAttemptState(intent, initiationAttempt(intent)) ===
		"sent_without_prompt" ||
	(!intent.provider_transaction_id &&
		initiationMetadataSchema.parse(intent.provider_metadata)
			.initiation_outcome === "unknown");
