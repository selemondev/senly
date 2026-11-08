import { ApiError, createPaymentError, paymentErrorFor } from "@senly/errors";
import type {
	CanonicalDarajaErrorCode,
	PaymentError,
	ProviderId,
} from "@senly/errors/types";
import * as z from "zod";

const failureCauseSchema = z
	.object({
		code: z.string().optional().catch(undefined),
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
	const { code, errorCode } = failureCauseSchema.parse(cause);
	if (errorCode === "TEST_CLOCKS_DISABLED") {
		return paymentErrorFor("test_clocks_disabled", at, null, provider);
	}
	if (code === "EOPENBREAKER") {
		return paymentErrorFor("provider_unavailable", at, null, provider);
	}
	return paymentErrorFor(fallback, at, null, provider);
};
