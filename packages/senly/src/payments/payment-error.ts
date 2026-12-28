import { ApiError, paymentErrorFor } from "@senly/errors";
import type { PaymentError } from "@senly/errors/types";
import * as z from "zod";

import { isBreakerRefusal } from "@/core/circuit-breaker";

import {
	type PaymentErrorContext,
	neutralPaymentErrorSource,
	type PaymentErrorOwner,
	paymentErrorSource,
	providerResultError,
} from "./provider-errors";

const failureCauseSchema = z
	.object({
		errorCode: z.string().optional().catch(undefined),
	})
	.catch({});

const causeErrorCode = (cause: unknown, fallback: string): string => {
	const { errorCode } = failureCauseSchema.parse(cause);
	if (errorCode === "TEST_CLOCKS_DISABLED") return "test_clocks_disabled";
	if (errorCode === "PAYMENT_METHOD_INACTIVE") return "payment_method_inactive";
	if (
		errorCode === "PAYMENT_AMOUNT_EXCEEDS_LIMIT" ||
		errorCode === "INVALID_AMOUNT"
	) {
		return "invalid_amount";
	}
	if (isBreakerRefusal(cause)) return "provider_unavailable";
	return fallback;
};

/** The payment error for a failed provider call; `fallback` covers a failure without a provider result. */
export const paymentErrorFromCause = (
	context: PaymentErrorContext,
	owner: PaymentErrorOwner | null,
	cause: unknown,
	at: Date,
	fallback: string,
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
	if (owner && providerCode.success) {
		return providerResultError(
			context,
			owner,
			"collect",
			providerCode.data,
			at,
		);
	}
	return paymentErrorFor(
		causeErrorCode(cause, fallback),
		at,
		owner
			? paymentErrorSource(context.paymentRegistry, owner)
			: neutralPaymentErrorSource,
	);
};
