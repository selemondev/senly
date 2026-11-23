import { paymentErrorFor } from "@senly/errors";
import { EventsEnum, PaymentIntentStatus } from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { realClock } from "@/core/context/clock";
import { isDarajaAdapter } from "@/core/providers/daraja";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import { enqueuePaymentInitiation } from "@/core/queue/queues/jobs";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { PaymentRequestContext } from "@/core/types/context";
import type {
	InternalQueues,
	PaymentInitiationJobData,
} from "@/core/types/queues.interface";

import type { PaymentRoute } from "../payment-method-router";
import { stkAccountReference } from "../stk-receipt";
import {
	closeLiveStkAttempts,
	currentStkRound,
	hasStkSendClaim,
	readStkRound,
	type StkRoundReader,
} from "./stk-attempts";

export const UNSENT_INITIATION_FAILURE_SOURCES = [
	PaymentIntentStatus.PROCESSING,
];

export const enqueueAttemptSend = async (
	context: { internalAdapter: StkRoundReader },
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
		initiation_attempt: currentStkRound(
			await readStkRound(context.internalAdapter, paymentIntent.id),
		),
	};
	if (isDarajaAdapter(route.adapter)) {
		data.provider_account_id = DARAJA_PROVIDER_ACCOUNT_ID;
		data.account_reference = stkAccountReference(paymentIntent);
	}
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
					(await hasStkSendClaim(context.internalAdapter, live.id))
				) {
					return null;
				}
				const failed =
					await context.internalAdapter.updatePaymentIntentStatusIfCurrent(
						paymentIntent.id,
						UNSENT_INITIATION_FAILURE_SOURCES,
						{ status: PaymentIntentStatus.FAILED, last_error: paymentError },
					);
				if (failed) {
					await closeLiveStkAttempts(context, failed.id, "FAIL", {
						last_error: paymentError,
					});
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
