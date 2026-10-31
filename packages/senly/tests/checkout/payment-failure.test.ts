import { describe, expect, test } from "vitest";

import { buyerPaymentFailureMessage } from "@/core/checkout/payment-failure";

describe("buyerPaymentFailureMessage", () => {
	test.each([
		["transaction_cancelled", "The payment was cancelled on the phone."],
		["insufficient_funds", "The M-PESA balance was too low for this payment."],
		["invalid_pin", "The M-PESA PIN was wrong."],
		["transaction_timeout", "The payment request timed out on the phone."],
		["transaction_expired", "The payment request expired before approval."],
		["daily_limit_exceeded", "The M-PESA daily limit was reached."],
	])("maps %s to a fixed message", (code, message) => {
		expect(buyerPaymentFailureMessage(code)).toBe(message);
	});

	test.each([
		"PAYMENT_INITIATION_FAILED",
		"invalid_credentials",
		"internal_server_error",
		"connect ECONNREFUSED 10.0.0.4:5432",
		null,
	])("answers %s with the generic message", (code) => {
		expect(buyerPaymentFailureMessage(code)).toBe(
			"The payment did not go through.",
		);
	});
});
