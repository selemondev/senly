import { paymentErrorFor } from "@senly/errors";
import { EventsEnum, PaymentIntentStatus } from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { realClock } from "@/core/context/clock";
import { routeErrorSource } from "@/core/payments/provider-errors";
import { enqueuePaymentInitiation } from "@/core/queue/queues/jobs";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { PaymentRequestContext } from "@/core/types/context";
import type {
	InternalQueues,
	PaymentInitiationJobData,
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
	options: { delayMs?: number } = {},
) => {
	const data: PaymentInitiationJobData = {
		payment_intent_id: paymentIntent.id,
		provider: paymentIntent.provider,
		provider_account_id: route.adapter.id,
		amount: paymentIntent.amount,
		currency: paymentIntent.currency,
		description: paymentIntent.description ?? undefined,
		initiation_attempt: currentPromptRound(
			await readAttemptRound(context.internalAdapter, paymentIntent.id),
		),
	};
	await enqueuePaymentInitiation(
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
		await enqueueAttemptSend(context, queues, route, paymentIntent);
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
						{ status: PaymentIntentStatus.FAILED },
					);
				if (failed) {
					await closeLiveAttempts(context, failed.id, "FAIL", {
						last_error: paymentError,
					});
					return (
						(await context.internalAdapter.findPaymentIntentById(failed.id)) ??
						failed
					);
				}
				return failed;
			},
			event: (failed) =>
				failed
					? {
							type: EventsEnum.PAYMENT_INTENT_FAILED,
							data: { payment_intent: failed, error: paymentError },
							object_type: "payment_intent",
							object_id: failed.id,
							api_version: context.version,
							request_id: context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_FAILED,
								failed.id,
							),
						}
					: null,
		});
		throw error;
	}
};
