import { describe, expect, test } from "vitest";

import { buildEmailContent } from "@/core/queue/workers/worker.config";

describe("invoice.payment_failed email for an amount-limit decline", () => {
	test("invalid_amount tells the customer to contact the merchant about the M-PESA limit", () => {
		const content = buildEmailContent(
			"invoice.payment_failed",
			{
				subscription_id: "sub_1",
				invoice_id: "in_1",
				invoice_number: "INV-0001",
				amount_due: 30_000_000,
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

		expect(content.subject).toBe("Invoice above the M-PESA limit");
		expect(content.text).toContain(
			"above the M-PESA limit and cannot be charged automatically. Contact the merchant to arrange payment.",
		);
	});
});
