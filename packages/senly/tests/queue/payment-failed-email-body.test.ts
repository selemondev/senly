import { describe, expect, test } from "vitest";

import { buildEmailContent } from "@/core/queue/workers/worker.config";

describe("invoice.payment_failed email for an invalid-amount decline", () => {
	test("invalid_amount tells the customer the invoice is not whole shillings and to contact the merchant", () => {
		const content = buildEmailContent(
			"invoice.payment_failed",
			{
				subscription_id: "sub_1",
				invoice_id: "in_1",
				invoice_number: "INV-0001",
				amount_due: 3_477,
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

		expect(content.subject).toBe("Invoice not payable by M-PESA");
		expect(content.text).toContain(
			"not a whole number of shillings, and M-PESA charges whole shillings, so it cannot be charged automatically. Contact the merchant to arrange payment.",
		);
	});
});
