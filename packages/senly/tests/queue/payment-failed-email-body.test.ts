import { describe, expect, test } from "vitest";

import { buildEmailContent } from "@/core/queue/workers/worker.config";
import { classifyRetryCode } from "@/core/subscriptions/retry-policy";

describe("invoice.payment_failed email for an invalid-amount decline", () => {
	test("invalid_amount tells the customer the invoice cannot be charged automatically and formats the amount with currency", () => {
		const content = buildEmailContent(
			"invoice.payment_failed",
			{
				subscription_id: "sub_1",
				invoice_id: "in_1",
				invoice_number: "INV-0001",
				amount_due: 3_477,
				currency: "USD",
				payment_link: null,
				attempt: 1,
				max_attempts: 4,
				error_code: "invalid_amount",
				retry_class: "stop",
				next_attempt_at: null,
				episode_end: 1_900_000_000,
				time_zone: "Africa/Nairobi",
			},
			"Africa/Nairobi",
		);

		expect(content.subject).toBe("Invoice not payable automatically");
		expect(content.text).toContain(
			"This invoice amount is not valid for automatic payment, so it cannot be charged automatically. Contact the merchant to arrange payment.",
		);
		expect(content.text).toContain("USD 34.77");
	});
});

describe("invoice.payment_failed email for an inactive provider", () => {
	test("payment_method_inactive says the payment network was unavailable and never blames the PIN", () => {
		const content = buildEmailContent(
			"invoice.payment_failed",
			{
				subscription_id: "sub_1",
				invoice_id: "in_1",
				invoice_number: "INV-0002",
				amount_due: 3_400,
				payment_link: null,
				attempt: 1,
				max_attempts: 4,
				error_code: "payment_method_inactive",
				retry_class: classifyRetryCode("payment_method_inactive"),
				next_attempt_at: null,
				episode_end: 1_900_000_000,
				time_zone: "Africa/Nairobi",
			},
			"Africa/Nairobi",
		);

		expect(content.text).toContain("The payment network was unavailable.");
		expect(content.text).not.toContain("M-PESA");
		expect(content.text).not.toContain("PIN was wrong");
	});
});
