import { randomUUID } from "node:crypto";

import * as z from "zod";

import type { PaymentIntentResponse } from "@/core/schemas";

type IntentMetadata = Pick<PaymentIntentResponse, "provider_metadata">;

const initiationMetadataSchema = z
	.looseObject({
		initiation_attempt: z.string().min(1).optional().catch(undefined),
	})
	.catch({});

export const initiationAttempt = (intent: IntentMetadata) =>
	initiationMetadataSchema.parse(intent.provider_metadata).initiation_attempt;

export const withNewInitiationAttempt = (intent: IntentMetadata) => ({
	...initiationMetadataSchema.parse(intent.provider_metadata),
	initiation_attempt: randomUUID(),
});
