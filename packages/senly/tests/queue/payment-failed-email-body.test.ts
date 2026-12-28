import { daraja } from "@senly/provider/daraja";
import { beforeAll, afterAll, describe, expect, test } from "vitest";

import { buildEmailContent } from "@/core/queue/workers/worker.config";
import { classifyRetryCode } from "@/core/subscriptions/retry-policy";
import { installCatalog } from "@/test-support/provider-scope";

let restoreCatalog: () => void;
beforeAll(() => {
	restoreCatalog = installCatalog({
		providers: { daraja: daraja() },
		mode: "test",
		transfers: [],
	});
});
afterAll(() => restoreCatalog());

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

test.each([false, true])(
	"a mobile reminder with auto_charge %s links to checkout without promising a prompt",
	(auto_charge) => {
		const link = "https://merchant.example.com/pay/pay_example";
		const content = buildEmailContent(
			"invoice.payment_retry_upcoming",
			{
				invoice_id: "in_1",
				invoice_number: "INV-0001",
				amount_due: 150000,
				currency: "KES",
				payment_link: link,
				attempt: 2,
				max_attempts: 4,
				next_attempt_at: 1900000000,
				time_zone: "Africa/Nairobi",
				final_attempt: false,
				auto_charge,
			},
			"Africa/Nairobi",
		);
		expect(content.subject).toBe("Payment reminder for invoice #INV-0001");
		expect(content.text).toContain(link);
		expect(content.text).toContain("KES 1,500.00");
		expect(content.text).not.toContain("attempt");
	},
);

test("an already queued mobile failure notice omits the old automatic retry schedule", () => {
	const email = buildEmailContent(
		"invoice.payment_failed",
		{
			subscription_id: "sub_1",
			invoice_id: "in_1",
			invoice_number: "INV-0001",
			amount_due: 150000,
			currency: "KES",
			payment_link: "https://merchant.example.com/pay/pay_example",
			attempt: 1,
			max_attempts: 4,
			retry_class: "funds",
			next_attempt_at: 1900000000,
			episode_end: 1900100000,
			time_zone: "Africa/Nairobi",
		},
		"Africa/Nairobi",
	);
	expect(email.text).not.toMatch(/attempt/i);
	expect(email.text).toContain("https://merchant.example.com/pay/pay_example");
});

test.each(["invalid_amount", "PAYMENT_AMOUNT_EXCEEDS_LIMIT", "invalid_phone"])(
	"mobile failure %s avoids automatic collection language",
	(error_code) => {
		const email = buildEmailContent(
			"invoice.payment_failed",
			{
				subscription_id: "sub_1",
				invoice_id: "in_1",
				invoice_number: "INV-0001",
				amount_due: 150000,
				currency: "KES",
				payment_link: null,
				attempt: 1,
				max_attempts: 4,
				error_code,
				retry_class: "stop",
				next_attempt_at: null,
				episode_end: 1900100000,
				time_zone: "Africa/Nairobi",
			},
			"Africa/Nairobi",
		);
		expect([email.subject, email.text, email.html].join(" ")).not.toMatch(
			/automatic/i,
		);
		expect(email.text).toContain("KES 1,500.00");
	},
);
