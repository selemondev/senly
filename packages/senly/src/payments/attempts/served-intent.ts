import type { PaymentError } from "@senly/errors/types";
import { PaymentProviders, type Providers } from "@senly/shared";

import type { PaymentIntentResponse } from "@/core/schemas";
import { lastErrorSchema } from "@/core/schemas/versions/2026-08-27/api/payment-intent.schema";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
} from "@/core/types/context";

import {
	type PaymentErrorRegistry,
	withServedPaymentError,
} from "../provider-errors";
import { isLivePaymentAttempt } from "./attempt-rounds";

const PROVIDERS: Record<string, Providers> = Object.fromEntries(
	Object.values(PaymentProviders).map((provider) => [provider, provider]),
);

const isServedLastError = (value: unknown): value is PaymentError | null =>
	value === null || lastErrorSchema.safeParse(value).success;

type ServingContext = {
	internalAdapter: Pick<InternalAdapter, "findLatestPaymentAttempts">;
	paymentRegistry: PaymentErrorRegistry;
};

const servedFromAttempt = <T extends PaymentIntentResponse>(
	paymentRegistry: PaymentErrorRegistry,
	intent: T,
	attempt: PaymentAttemptRecord | undefined,
): T => {
	if (!attempt || !isLivePaymentAttempt(attempt)) {
		return withServedPaymentError(paymentRegistry, intent);
	}
	const attemptError = isServedLastError(attempt.last_error)
		? attempt.last_error
		: undefined;
	return withServedPaymentError(
		paymentRegistry,
		{
			...intent,
			provider: PROVIDERS[attempt.provider] ?? intent.provider,
			phone_number: attempt.payer_identifier ?? intent.phone_number,
			last_error: attemptError === undefined ? intent.last_error : attemptError,
		},
		attemptError === undefined
			? { provider: intent.provider }
			: { provider: attempt.provider, network: attempt.network },
	);
};

export const servePaymentIntents = async <T extends PaymentIntentResponse>(
	{ internalAdapter, paymentRegistry }: ServingContext,
	intents: readonly T[],
): Promise<T[]> => {
	const latest = await internalAdapter.findLatestPaymentAttempts(
		intents.map((intent) => intent.id),
	);
	return intents.map((intent) =>
		servedFromAttempt(paymentRegistry, intent, latest.get(intent.id)),
	);
};

export const servePaymentIntent = async <T extends PaymentIntentResponse>(
	context: ServingContext,
	intent: T,
): Promise<T> => (await servePaymentIntents(context, [intent]))[0]!;
