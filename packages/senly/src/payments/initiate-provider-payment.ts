import type { PaymentIntentResponse } from "../schemas";
import type { InternalQueues } from "../types/queues.interface";
import { ProviderCapability, paymentRegistry } from "./registry";

/**
 * Route a payment intent to its provider for initiation; throws
 * `PAYMENT_PROVIDER_NOT_SUPPORTED` or `PAYMENT_CAPABILITY_UNSUPPORTED`.
 */
export const initiateProviderPayment = async (
	queues: InternalQueues,
	paymentIntent: PaymentIntentResponse,
) => {
	const provider = paymentRegistry.assertSupports(
		paymentIntent.provider,
		ProviderCapability.INITIATE_PUSH,
	);
	await provider.initiate({ queues }, paymentIntent);
};
