import { paymentErrorFor } from "@senly/errors";
import { EventsEnum, PaymentIntentStatus } from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { realClock } from "@/core/context/clock";

import type { PaymentIntentResponse } from "../schemas";
import type { PaymentRequestContext } from "../types/context";
import type { InternalQueues } from "../types/queues.interface";
import { hasInitiationClaim } from "./initiation-attempt";
import type { ProviderRegistry } from "./provider-registry";
import { ProviderCapability } from "./registry";

export const UNSENT_INITIATION_FAILURE_SOURCES = [
	PaymentIntentStatus.PROCESSING,
];

export const initiateProviderPayment = async (
	paymentRegistry: ProviderRegistry,
	queues: InternalQueues,
	paymentIntent: PaymentIntentResponse,
	options: { delayMs?: number } = {},
) => {
	const provider = paymentRegistry.assertSupports(
		paymentIntent.provider,
		ProviderCapability.INITIATE_PUSH,
		paymentIntent.test_clock_id,
	);
	await provider.initiate({ queues, delayMs: options.delayMs }, paymentIntent);
};

export const initiateProviderPaymentOrFail = async (
	context: PaymentRequestContext,
	queues: InternalQueues,
	paymentIntent: PaymentIntentResponse,
	options: { beforeEnqueue?: () => Promise<void> } = {},
) => {
	try {
		await options.beforeEnqueue?.();
		await initiateProviderPayment(
			context.paymentRegistry,
			queues,
			paymentIntent,
		);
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
				if (!live || hasInitiationClaim(live)) return null;
				return context.internalAdapter.updatePaymentIntentStatusIfCurrent(
					paymentIntent.id,
					UNSENT_INITIATION_FAILURE_SOURCES,
					{ status: PaymentIntentStatus.FAILED, last_error: paymentError },
				);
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
