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
		"findLatestPaymentAttempts" | "listPaymentAttemptsForIntent"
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
	attempts?: readonly PaymentAttemptRecord[],
): T => {
	const latestAttempt = attempt
		? paymentAttemptResponse(attempt, paymentRegistry)
		: null;
	const nextAction =
		attempt && isLivePaymentAttempt(attempt)
			? (latestAttempt?.next_action ?? null)
			: null;
	return {
		...intent,
		latest_attempt: latestAttempt,
		next_action: nextAction,
		...(attempts !== undefined && {
			attempts: attempts.map((entry) =>
				paymentAttemptResponse(entry, paymentRegistry),
			),
		}),
	};
};

export const servePaymentIntents = async <T extends PaymentIntentResponse>(
	{ internalAdapter, paymentRegistry }: ServingContext,
	intents: readonly T[],
	options?: ServePaymentIntentOptions,
): Promise<T[]> => {
	const expandAttempts = options?.expand?.includes("attempts") ?? false;
	const latest = await internalAdapter.findLatestPaymentAttempts(
		intents.map((intent) => intent.id),
	);
	if (!expandAttempts) {
		return intents.map((intent) =>
			servedFromAttempt(paymentRegistry, intent, latest.get(intent.id)),
		);
	}
	const attemptsByIntent = new Map<string, readonly PaymentAttemptRecord[]>();
	await Promise.all(
		intents.map(async (intent) => {
			attemptsByIntent.set(
				intent.id,
				await internalAdapter.listPaymentAttemptsForIntent(intent.id),
			);
		}),
	);
	return intents.map((intent) =>
		servedFromAttempt(
			paymentRegistry,
			intent,
			latest.get(intent.id),
			attemptsByIntent.get(intent.id) ?? [],
		),
	);
};

export const servePaymentIntent = async <T extends PaymentIntentResponse>(
	context: ServingContext,
	intent: T,
	options?: ServePaymentIntentOptions,
): Promise<T> => (await servePaymentIntents(context, [intent], options))[0]!;
