import type { PaymentError } from "@senly/errors/types";

import type { PaymentIntentResponse } from "@/core/schemas";
import { lastErrorSchema } from "@/core/schemas/versions/2026-08-27/api/payment-intent.schema";
import {
	PUBLISHED_PROVIDER,
	publishedProviderSchema,
} from "@/core/schemas/versions/2026-08-27/api/published-provider";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
} from "@/core/types/context";

import { phoneNumberOfPayer } from "../payer-identifier";
import {
	type PaymentErrorRegistry,
	withServedPaymentError,
} from "../provider-errors";
import { isLivePaymentAttempt } from "./attempt-rounds";

const isServedLastError = (value: unknown): value is PaymentError | null =>
	value === null || lastErrorSchema.safeParse(value).success;

const publishedProviderOf = (provider: string): string => {
	const parsed = publishedProviderSchema.safeParse(provider);
	return parsed.success ? parsed.data : PUBLISHED_PROVIDER;
};

type ServingContext = {
	internalAdapter: Pick<InternalAdapter, "findLatestPaymentAttempts">;
	paymentRegistry: PaymentErrorRegistry;
};

const servedFromAttempt = <T extends PaymentIntentResponse>(
	paymentRegistry: PaymentErrorRegistry,
	intent: T,
	attempt: PaymentAttemptRecord | undefined,
): T => {
	const fallbackProvider = publishedProviderOf(intent.provider);
	if (!attempt || !isLivePaymentAttempt(attempt)) {
		return withServedPaymentError(
			paymentRegistry,
			{ ...intent, provider: fallbackProvider },
			attempt
				? { provider: attempt.provider, network: attempt.network }
				: { provider: intent.provider },
		);
	}
	const attemptError = isServedLastError(attempt.last_error)
		? attempt.last_error
		: undefined;
	const published = publishedProviderSchema.safeParse(attempt.provider);
	return withServedPaymentError(
		paymentRegistry,
		{
			...intent,
			provider: published.success ? published.data : fallbackProvider,
			phone_number: published.success
				? (phoneNumberOfPayer(attempt) ?? intent.phone_number)
				: intent.phone_number,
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
