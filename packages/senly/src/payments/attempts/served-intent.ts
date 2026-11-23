import type { PaymentError } from "@senly/errors/types";
import { PaymentProviders, type Providers } from "@senly/shared";

import type { PaymentIntentResponse } from "@/core/schemas";
import { lastErrorSchema } from "@/core/schemas/versions/2026-08-27/api/payment-intent.schema";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
} from "@/core/types/context";

import { isLivePaymentAttempt } from "./attempt-rounds";

const PROVIDERS: Record<string, Providers> = Object.fromEntries(
	Object.values(PaymentProviders).map((provider) => [provider, provider]),
);

const isServedLastError = (value: unknown): value is PaymentError | null =>
	value === null || lastErrorSchema.safeParse(value).success;

const servedFromAttempt = <T extends PaymentIntentResponse>(
	intent: T,
	attempt: PaymentAttemptRecord | undefined,
): T => {
	if (!attempt || !isLivePaymentAttempt(attempt)) return intent;
	return {
		...intent,
		provider: PROVIDERS[attempt.provider] ?? intent.provider,
		phone_number: attempt.payer_identifier ?? intent.phone_number,
		last_error: isServedLastError(attempt.last_error)
			? attempt.last_error
			: intent.last_error,
	};
};

export const servePaymentIntents = async <T extends PaymentIntentResponse>(
	internalAdapter: Pick<InternalAdapter, "findLatestPaymentAttempts">,
	intents: readonly T[],
): Promise<T[]> => {
	const latest = await internalAdapter.findLatestPaymentAttempts(
		intents.map((intent) => intent.id),
	);
	return intents.map((intent) =>
		servedFromAttempt(intent, latest.get(intent.id)),
	);
};

export const servePaymentIntent = async <T extends PaymentIntentResponse>(
	internalAdapter: Pick<InternalAdapter, "findLatestPaymentAttempts">,
	intent: T,
): Promise<T> => (await servePaymentIntents(internalAdapter, [intent]))[0]!;
