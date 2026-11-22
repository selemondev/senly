import { randomUUID } from "node:crypto";

import type {
	StkInitiationAttemptEvent,
	StkInitiationAttemptState,
} from "@senly/machines/stk_initiation_attempt/stk_initiation_attempt.machine";
import { stkInitiationAttemptLifecycle } from "@senly/machines/stk_initiation_attempt/stk_initiation_attempt.transition.machine";
import * as z from "zod";

import { isInitiationOutcomeUnknown } from "@/core/providers/daraja/initiation-outcome";
import type { PaymentIntentResponse } from "@/core/schemas";

import { readSendState, whenSendStateUnreadable } from "./send-state";

type IntentMetadata = Pick<PaymentIntentResponse, "provider_metadata">;

const sendStateSchema = z.object({
	initiation_attempt: z.string().min(1).optional(),
	initiation_sent_attempt: z.string().nullable().optional(),
	prompt_attempt: z.string().nullable().optional(),
	prompt_sent_at: z.string().optional(),
});

const initiationMetadataSchema = z
	.looseObject({
		initiation_attempt: z.string().min(1).optional().catch(undefined),
		initiation_outcome: z.string().optional().catch(undefined),
		initiation_not_before: z.string().optional().catch(undefined),
		initiation_not_before_attempt: z
			.string()
			.nullable()
			.optional()
			.catch(undefined),
		earlier_checkout_request_ids: z
			.array(z.string())
			.optional()
			.catch(undefined),
		prompt_phone_numbers: z
			.record(z.string(), z.string())
			.optional()
			.catch(undefined),
	})
	.catch({});

const stkSendState = (intent: IntentMetadata) =>
	readSendState("payment_intent", sendStateSchema, intent.provider_metadata);

const providerMetadataSchema = z.record(z.string(), z.unknown()).catch({});

export const providerMetadataRecord = (intent: IntentMetadata) =>
	providerMetadataSchema.parse(intent.provider_metadata ?? {});

export interface StkPromptHistory {
	earlier_checkout_request_ids?: string[];
	prompt_phone_numbers?: Record<string, string>;
}

export const stkPromptHistory = (intent: IntentMetadata): StkPromptHistory => {
	const { earlier_checkout_request_ids, prompt_phone_numbers } =
		initiationMetadataSchema.parse(intent.provider_metadata);
	const history: StkPromptHistory = {};
	if (earlier_checkout_request_ids) {
		history.earlier_checkout_request_ids = earlier_checkout_request_ids;
	}
	if (prompt_phone_numbers) history.prompt_phone_numbers = prompt_phone_numbers;
	return history;
};

export const initiationAttempt = (intent: IntentMetadata) =>
	stkSendState(intent).initiation_attempt;

export const withNewInitiationAttempt = (intent: IntentMetadata) => {
	stkSendState(intent);
	return {
		...initiationMetadataSchema.parse(intent.provider_metadata),
		initiation_attempt: randomUUID(),
	};
};

export const withInitiationNotBefore = (
	intent: IntentMetadata,
	notBefore: Date,
) => ({
	...providerMetadataRecord(intent),
	initiation_not_before: notBefore.toISOString(),
	initiation_not_before_attempt: initiationAttempt(intent) ?? null,
});

export const initiationNotBefore = (intent: IntentMetadata) => {
	const metadata = initiationMetadataSchema.parse(intent.provider_metadata);
	if (
		metadata.initiation_not_before === undefined ||
		metadata.initiation_not_before_attempt !==
			(metadata.initiation_attempt ?? null)
	) {
		return null;
	}
	const notBefore = Date.parse(metadata.initiation_not_before);
	return Number.isNaN(notBefore) ? null : new Date(notBefore);
};

export const latestPromptAt = (
	intent: Pick<PaymentIntentResponse, "provider_metadata" | "updated_at">,
) =>
	Math.max(
		initiationNotBefore(intent)?.getTime() ?? 0,
		// Rounding updated_at up a second can space a prompt a second longer, never shorter.
		((intent.updated_at ?? 0) + 1) * 1000,
	);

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
	const metadata = stkSendState(intent);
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

export const hasInitiationClaim = (
	intent: Pick<
		PaymentIntentResponse,
		"provider_metadata" | "provider_transaction_id"
	>,
) =>
	whenSendStateUnreadable(
		true,
		() => stkAttemptState(intent, initiationAttempt(intent)) !== "not_sent",
	);

export const stkAttemptPhase = (
	intent: Pick<
		PaymentIntentResponse,
		"provider_metadata" | "provider_transaction_id"
	>,
	attempt: string | undefined,
): StkInitiationAttemptState => {
	if (initiationAttempt(intent) !== attempt) return "superseded";
	const state = stkAttemptState(intent, attempt);
	return state === "sent_without_prompt" &&
		isInitiationOutcomeUnknown(intent.provider_metadata)
		? "outcome_unknown"
		: state;
};

export const changeStkAttempt =
	<TChange>(
		attempt: string | undefined,
		event: StkInitiationAttemptEvent,
		change: (
			current: PaymentIntentResponse,
			next: StkInitiationAttemptState,
		) => TChange | null,
	) =>
	(current: PaymentIntentResponse): TChange | null => {
		const phase = stkAttemptPhase(current, attempt);
		return stkInitiationAttemptLifecycle.can(phase, event)
			? change(current, stkInitiationAttemptLifecycle.transition(phase, event))
			: null;
	};

const CLAIM: StkInitiationAttemptEvent = { type: "CLAIM" };

export const claimedInitiationMetadata = (
	intent: Pick<
		PaymentIntentResponse,
		"status" | "provider_metadata" | "provider_transaction_id"
	>,
	attempt: string | undefined,
	sentAt: Date,
) =>
	intent.status === "PROCESSING" &&
	stkInitiationAttemptLifecycle.can(stkAttemptPhase(intent, attempt), CLAIM)
		? {
				...providerMetadataRecord(intent),
				initiation_sent_attempt: attempt ?? null,
				initiation_sent_at: sentAt.toISOString(),
			}
		: null;

export const earlierCheckoutRequestIds = (intent: IntentMetadata) =>
	initiationMetadataSchema.parse(intent.provider_metadata)
		.earlier_checkout_request_ids ?? [];

export const promptPhoneNumbers = (intent: IntentMetadata) =>
	initiationMetadataSchema.parse(intent.provider_metadata)
		.prompt_phone_numbers ?? {};

export const awaitsUnrecordedStkPrompt = (
	intent: Pick<
		PaymentIntentResponse,
		"provider_metadata" | "provider_transaction_id"
	>,
) =>
	whenSendStateUnreadable(
		true,
		() =>
			stkAttemptState(intent, initiationAttempt(intent)) ===
			"sent_without_prompt",
	) ||
	(!intent.provider_transaction_id &&
		isInitiationOutcomeUnknown(intent.provider_metadata));

export const isUnsentPaymentIntent = (
	intent: Pick<
		PaymentIntentResponse,
		"status" | "provider_metadata" | "provider_transaction_id"
	>,
) =>
	intent.status === "REQUIRES_CONFIRMATION" &&
	!intent.provider_transaction_id &&
	!awaitsUnrecordedStkPrompt(intent);

export const wasStkPromptSent = (
	intent: Pick<
		PaymentIntentResponse,
		"status" | "provider_metadata" | "provider_transaction_id"
	>,
) =>
	intent.status === "CANCELED" || intent.status === "FAILED"
		? Boolean(intent.provider_transaction_id) ||
			awaitsUnrecordedStkPrompt(intent)
		: !isUnsentPaymentIntent(intent);
