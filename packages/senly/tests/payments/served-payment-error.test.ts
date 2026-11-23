import { describe, expect, test } from "vitest";

import { withServedPaymentError } from "@/core/payments/provider-errors";
import { DARAJA_PROVIDER_ID } from "@/core/providers/daraja";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

describe("served last_error", () => {
	test("rewords a stored M-PESA error with the current wording and keeps its code, provider code and timestamp", () => {
		const served = withServedPaymentError(createTestPaymentRegistry(), {
			provider: DARAJA_PROVIDER_ID,
			last_error: {
				type: "payment_error",
				code: "insufficient_funds",
				message: "Insufficient balance on the customer's account.",
				action: "Ask the customer to top up.",
				provider_code: "1",
				timestamp: "2026-08-30T10:15:00.000Z",
			},
		});

		expect(served.last_error).toEqual({
			type: "payment_error",
			code: "insufficient_funds",
			message: "The customer's M-PESA balance was too low for this payment.",
			action:
				"Show the customer message and offer a new payment once the buyer has topped up M-PESA.",
			agent: {
				retry: "new_payment",
				needs_customer: true,
				instruction:
					"Do not confirm this payment intent again; create a new payment intent with POST /payment_intents when the buyer asks to pay again.",
			},
			url: "https://senly.dev/docs/errors/insufficient-funds",
			provider_code: "1",
			timestamp: "2026-08-30T10:15:00.000Z",
		});
		expect(Object.keys(served.last_error ?? {})).toEqual([
			"type",
			"code",
			"message",
			"action",
			"agent",
			"url",
			"provider_code",
			"timestamp",
		]);
	});

	test("serves a stored value that is not a payment error unchanged", () => {
		const served = withServedPaymentError(createTestPaymentRegistry(), {
			provider: DARAJA_PROVIDER_ID,
			last_error: { message: "Send failed before a code was recorded." },
		});

		expect(served.last_error).toEqual({
			message: "Send failed before a code was recorded.",
		});
	});
});
