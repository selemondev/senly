import { paymentAttemptResponse } from "@/core/db/adapters/internal/responses/billing";
import type { PaymentIntentResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
} from "@/core/types/context";

import type { PaymentErrorRegistry } from "../provider-errors";
import { isLivePaymentAttempt } from "./attempt-rounds";

type ServingContext = {
	internalAdapter: Pick<
		InternalAdapter,
		"findLatestPaymentAttempts" | "listPaymentAttemptsForIntents"
	>;
	paymentRegistry: PaymentErrorRegistry;
};

export type ServePaymentIntentOptions = {
	expand?: readonly string[];
};

const servedFromAttempt = <T extends PaymentIntentResponse>(
	paymentRegistry: PaymentErrorRegistry,
	intent: T,
	attempt: PaymentAttemptRecord | undefined,
): T => {
	if (
		!attempt ||
		attempt.id !== intent.latest_attempt?.id ||
		attempt.status !== intent.latest_attempt.status
	) {
		return intent;
	}
	const latestAttempt = paymentAttemptResponse(attempt, paymentRegistry);
	return {
		...intent,
		latest_attempt: latestAttempt,
		next_action: isLivePaymentAttempt(attempt)
			? latestAttempt.next_action
			: null,
	};
};

export const servePaymentIntents = async <T extends PaymentIntentResponse>(
	{ internalAdapter, paymentRegistry }: ServingContext,
	intents: readonly T[],
	options?: ServePaymentIntentOptions,
): Promise<T[]> => {
	const latest = await internalAdapter.findLatestPaymentAttempts(
		intents.map((intent) => intent.id),
	);
	const served = intents.map((intent) =>
		servedFromAttempt(paymentRegistry, intent, latest.get(intent.id)),
	);
	if (!options?.expand?.includes("attempts")) return served;
	const attempts = await internalAdapter.listPaymentAttemptsForIntents(
		served.map((intent) => intent.id),
	);
	return served.map((intent) => ({
		...intent,
		attempts: (attempts.get(intent.id) ?? []).map((entry) =>
			paymentAttemptResponse(entry, paymentRegistry),
		),
	}));
};

export const servePaymentIntent = async <T extends PaymentIntentResponse>(
	context: ServingContext,
	intent: T,
	options?: ServePaymentIntentOptions,
): Promise<T> => (await servePaymentIntents(context, [intent], options))[0]!;
