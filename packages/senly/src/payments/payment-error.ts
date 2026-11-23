import { ApiError, createPaymentError, paymentErrorFor } from "@senly/errors";
import type {
	CanonicalDarajaErrorCode,
	PaymentError,
	ProviderId,
} from "@senly/errors/types";
import * as z from "zod";

import { isBreakerRefusal } from "@/core/circuit-breaker";

const failureCauseSchema = z
	.object({
		errorCode: z.string().optional().catch(undefined),
	})
	.catch({});

/** The registry error for a failed provider call; `fallback` covers a failure without a provider result. */
export const paymentErrorFromCause = (
	provider: ProviderId,
	cause: unknown,
	at: Date,
	fallback: CanonicalDarajaErrorCode,
): PaymentError => {
	const providerFailure =
		!(cause instanceof ApiError) &&
		cause instanceof Error &&
		cause.cause instanceof ApiError
			? cause.cause
			: cause;
	const providerCode = z
		.string()
		.safeParse(
			providerFailure instanceof ApiError
				? providerFailure.context?.provider_code
				: null,
		);
	if (providerCode.success) {
		return createPaymentError(provider, providerCode.data, at);
	}
	const { errorCode } = failureCauseSchema.parse(cause);
	if (errorCode === "TEST_CLOCKS_DISABLED") {
		return paymentErrorFor("test_clocks_disabled", at, null, provider);
	}
	if (errorCode === "PAYMENT_METHOD_INACTIVE") {
		return paymentErrorFor("payment_method_inactive", at, null, provider);
	}
	if (
		errorCode === "PAYMENT_AMOUNT_EXCEEDS_LIMIT" ||
		errorCode === "INVALID_AMOUNT"
	) {
		return paymentErrorFor("invalid_amount", at, null, provider);
	}
	if (isBreakerRefusal(cause)) {
		return paymentErrorFor("provider_unavailable", at, null, provider);
	}
	return paymentErrorFor(fallback, at, null, provider);
};
