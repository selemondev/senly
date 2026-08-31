import type { PaymentIntentResponse } from "../schemas";
import type { InternalQueues } from "../types/queues.interface";
import { ProviderCapability, paymentRegistry } from "./registry";

/**
 * Route a payment intent to its provider for initiation. Resolution is
 * registry-driven and capability-gated — no provider-name `switch`. An
 * unregistered provider raises `PAYMENT_PROVIDER_NOT_SUPPORTED` (unchanged); a
 * registered provider that cannot initiate raises `PAYMENT_CAPABILITY_UNSUPPORTED`.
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
