import { createPaymentError } from "@senly/errors";
import { PaymentProviders } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { classifyRetryCode } from "@/core/subscriptions/retry-policy";

const AT = new Date("2030-01-01T00:00:00.000Z");

describe("dunning retry class for amount-limit declines", () => {
	test("ResultCode 3 (amount above the M-PESA maximum) stops auto-charge like PAYMENT_AMOUNT_EXCEEDS_LIMIT", () => {
		const { code } = createPaymentError(PaymentProviders.DARAJA, "3", AT);

		expect(classifyRetryCode(code)).toBe(
			classifyRetryCode("PAYMENT_AMOUNT_EXCEEDS_LIMIT"),
		);
	});

	test("ResultCode 8 (merchant account balance limit) retries as a provider-side failure", () => {
		const { code } = createPaymentError(PaymentProviders.DARAJA, "8", AT);

		expect({ code, retryClass: classifyRetryCode(code) }).toEqual({
			code: "merchant_balance_limit_exceeded",
			retryClass: "provider",
		});
	});
});
