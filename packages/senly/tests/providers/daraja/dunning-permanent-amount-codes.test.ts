import { MPESA_ERROR_SOURCE, providerPaymentError } from "@senly/errors";
import { PaymentProviders } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	classifyRetryCode,
	DEFAULT_DUNNING_CONFIG,
	planNextRetry,
} from "@/core/subscriptions/retry-policy";

const AT = new Date("2030-01-01T00:00:00.000Z");

describe("dunning retry class for amount-limit declines", () => {
	test("ResultCode 3 (amount above the M-PESA maximum) stops auto-charge like PAYMENT_AMOUNT_EXCEEDS_LIMIT", () => {
		const { code } = providerPaymentError(
			"collect",
			"3",
			AT,
			MPESA_ERROR_SOURCE,
		).error;

		expect(classifyRetryCode(code)).toBe(
			classifyRetryCode("PAYMENT_AMOUNT_EXCEEDS_LIMIT"),
		);
	});

	test("ResultCode 8 (merchant account balance limit) retries as a provider-side failure", () => {
		const { code } = providerPaymentError(
			"collect",
			"8",
			AT,
			MPESA_ERROR_SOURCE,
		).error;

		expect({ code, retryClass: classifyRetryCode(code) }).toEqual({
			code: "merchant_balance_limit_exceeded",
			retryClass: "provider",
		});
	});
});

describe("dunning retry class for an inactive provider", () => {
	const plan = (code: string) =>
		planNextRetry({
			code,
			attempt: 1,
			failedAt: AT,
			firstFailureAt: AT,
			zone: "Africa/Nairobi",
			invoiceId: "inv_inactive",
			config: { ...DEFAULT_DUNNING_CONFIG, paydayWindow: false },
		});

	test("payment_method_inactive retries on the provider schedule, not as a customer decline", () => {
		const inactive = plan("payment_method_inactive");

		expect(inactive.retryClass).toBe("provider");
		expect(inactive.nextAttemptAt).toEqual(
			plan("payment_initiation_failed").nextAttemptAt,
		);
		expect(inactive.nextAttemptAt).not.toEqual(
			plan("invalid_pin").nextAttemptAt,
		);
	});
});
