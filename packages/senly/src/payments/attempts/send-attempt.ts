import { paymentErrorFor } from "@senly/errors";
import { EventsEnum, PaymentIntentStatus } from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { routeErrorSource } from "@/core/payments/provider-errors";
import { enqueueAttemptSendJob } from "@/core/queue/queues/jobs";
import type { PaymentIntentResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type {
	AttemptSendJobData,
	InternalQueues,
} from "@/core/types/queues.interface";

import type { PaymentRoute } from "../payment-method-router";
import {
	closeLiveAttempts,
	currentPromptRound,
	hasPromptSendClaim,
	readAttemptRound,
	type AttemptRoundReader,
} from "./attempt-rounds";

export const UNSENT_INITIATION_FAILURE_SOURCES = [
	PaymentIntentStatus.PROCESSING,
];

export const enqueueAttemptSend = async (
	context: { internalAdapter: AttemptRoundReader },
	queues: InternalQueues,
	route: PaymentRoute,
	paymentIntent: PaymentIntentResponse,
	options: { delayMs?: number; explicitConfirmation?: boolean } = {},
) => {
	const attempts = await context.internalAdapter.listPaymentAttemptsForIntent(
		paymentIntent.id,
	);
	const latest = attempts[attempts.length - 1];
	if (
		options.explicitConfirmation &&
		paymentIntent.latest_attempt &&
		latest?.id !== paymentIntent.latest_attempt.id
	)
		return;
	const data: AttemptSendJobData = {
		attempt_id: latest?.id ?? paymentIntent.id,
		payment_intent_id: paymentIntent.id,
		network: latest?.network ?? route.network.id,
	};
	if (
		options.explicitConfirmation &&
		(paymentIntent.subscription_id || paymentIntent.invoice_id) &&
		latest &&
		latest.id === paymentIntent.latest_attempt?.id
	)
		data.explicit_confirmation = true;
	await enqueueAttemptSendJob(
		queues,
		data,
		options.delayMs ? { delay: options.delayMs } : undefined,
	);
};

export const enqueueAttemptSendOrFail = async (
	context: PaymentRequestContext,
	queues: InternalQueues,
	route: PaymentRoute,
	paymentIntent: PaymentIntentResponse,
	options: { beforeEnqueue?: () => Promise<void> } = {},
) => {
	try {
		await options.beforeEnqueue?.();
		await enqueueAttemptSend(context, queues, route, paymentIntent, {
			explicitConfirmation: true,
		});
	} catch (error) {
		const paymentError = paymentErrorFor(
			"payment_initiation_failed",
			realClock.now(),
			routeErrorSource(route),
		);
		await atomicStateChange(context.adapter, context.internalAdapter, {
			requireTransaction: true,
			execute: async () => {
				await context.internalAdapter.lockPaymentIntent(paymentIntent.id);
				const live = await context.internalAdapter.findPaymentIntentById(
					paymentIntent.id,
				);
				if (
					!live ||
					(await hasPromptSendClaim(context.internalAdapter, live.id))
				) {
					return null;
				}
				const failed =
					await context.internalAdapter.updatePaymentIntentStatusIfCurrent(
						paymentIntent.id,
						UNSENT_INITIATION_FAILURE_SOURCES,
						{ status: PaymentIntentStatus.REQUIRES_CONFIRMATION },
					);
				if (failed) {
					await closeLiveAttempts(context, failed.id, "FAIL", {
						last_error: paymentError,
					});
					const refreshed =
						(await context.internalAdapter.findPaymentIntentById(failed.id)) ??
						failed;
					return {
						paymentIntent: refreshed,
						attemptId: refreshed.latest_attempt?.id ?? live.latest_attempt?.id,
					};
				}
				return null;
			},
			event: (result) =>
				result
					? {
							type: EventsEnum.PAYMENT_INTENT_FAILED,
							data: {
								payment_intent: result.paymentIntent,
								error: paymentError,
							},
							object_type: "payment_intent",
							object_id: result.paymentIntent.id,
							api_version: context.version,
							request_id: context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_FAILED,
								`${result.paymentIntent.id}:${result.attemptId ?? context.requestId}`,
							),
						}
					: null,
		});
		throw error;
	}
};

export const retireUnconfirmedSubscriptionPrompt = async (
	context: Pick<PaymentContext, "adapter">,
	store: InternalAdapter,
	intent: PaymentIntentResponse,
	attemptId: string | undefined,
	initiationRound?: string,
) => {
	if (
		!intent.subscription_id &&
		(!intent.invoice_id ||
			!(await store.findInvoiceById(intent.invoice_id))?.subscription_id)
	)
		return false;
	return runWithTransaction(
		context.adapter,
		async () => {
			await store.lockPaymentIntent(intent.id);
			const round = await readAttemptRound(store, intent.id, { lock: true });
			const attempt = round.latest;
			if (!attempt || attempt.id !== attemptId) return true;
			if (initiationRound && currentPromptRound(round) !== initiationRound)
				return true;
			if (attempt.sent_at) return false;
			if (attempt.status !== "STARTED" || attempt.flow !== "PUSH_PROMPT")
				return true;
			const updated = await store.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.PROCESSING],
				{ status: PaymentIntentStatus.REQUIRES_CONFIRMATION },
			);
			if (updated)
				await store.updatePaymentAttemptStatusIfCurrent(
					attempt.id,
					["STARTED"],
					{ status: "SUPERSEDED", next_action: null, next_check_at: null },
				);
			return true;
		},
		{ requireTransaction: true },
	);
};
