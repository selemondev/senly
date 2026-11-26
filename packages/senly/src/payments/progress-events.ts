import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import type {
	PaymentAttemptResponse,
	PaymentIntentResponse,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";

export const PaymentProgress = {
	PROMPT_REQUESTED: "payment_intent.prompt_requested",
	PROMPT_ACCEPTED: "payment_intent.prompt_accepted",
	PROMPT_REJECTED: "payment_intent.prompt_rejected",
	PROMPT_UNCONFIRMED: "payment_intent.prompt_unconfirmed",
	CALLBACK_RECEIVED: "payment_intent.callback_received",
	VERIFIED: "payment_intent.verified",
	RETRY_SCHEDULED: "payment_intent.retry_scheduled",
} as const;

export type PaymentProgressType =
	(typeof PaymentProgress)[keyof typeof PaymentProgress];

export type PaymentVerificationOutcome =
	| "succeeded"
	| "failed"
	| "pending"
	| "refused"
	| "unavailable";

export type PaymentProgressDetails = {
	phone?: string;
	checkout_request_id?: string;
	latency_ms?: number;
	outcome?: PaymentVerificationOutcome;
	attempt?: number;
	max_attempts?: number;
	next_attempt_at?: string;
};

export type PaymentProgressResource = Pick<PaymentIntentResponse, "id"> &
	Partial<
		Pick<PaymentIntentResponse, "amount" | "currency" | "latest_attempt">
	> & {
		last_error?: PaymentAttemptResponse["last_error"];
	};

export const MASK = "••••";

/** Masks an M-PESA phone number to its local prefix and last four digits: `254712343813` → `07••••3813`. */
export const maskPhoneNumber = (phone: string): string => {
	const digits = phone.replace(/\D/g, "");
	const local = digits.startsWith("254") ? `0${digits.slice(3)}` : digits;
	return local.length < 8
		? MASK
		: `${local.slice(0, 2)}${MASK}${local.slice(-4)}`;
};

export const emitPaymentProgress = (
	context: PaymentContext,
	type: PaymentProgressType,
	intent: PaymentProgressResource,
	details: PaymentProgressDetails = {},
) =>
	emitEvent(context, {
		type,
		data: buildEventData({
			domain: "payment_intent",
			action: type.slice("payment_intent.".length),
			outcome:
				type === PaymentProgress.PROMPT_REJECTED || details.outcome === "failed"
					? "failed"
					: "info",
			resource: {
				id: intent.id,
				amount: intent.amount,
				currency: intent.currency,
				last_error: intent.last_error ?? intent.latest_attempt?.last_error,
			},
			details,
		}),
	});
