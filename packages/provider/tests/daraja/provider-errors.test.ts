import {
	customerPaymentMessage,
	type PaymentErrorSource,
	paymentErrorFor,
	providerPaymentError,
} from "@senly/errors";
import { normalizeProviderErrorCode } from "@senly/errors/utils";
import { describe, expect, it } from "vitest";

import { MPESA_ERROR_SOURCE } from "../../src/daraja/index.js";

const AT = new Date("2030-01-01T00:00:00.000Z");

describe("provider result codes", () => {
	it("normalizes string and numeric provider result codes", () => {
		expect(normalizeProviderErrorCode(" 1032 ")).toBe("1032");
		expect(normalizeProviderErrorCode(1)).toBe("1");
	});

	it("maps an M-PESA result code to its payment error and definition", () => {
		const mapped = providerPaymentError("collect", "1", AT, MPESA_ERROR_SOURCE);

		expect(mapped).toEqual({
			error: {
				type: "payment_error",
				code: "insufficient_funds",
				message: "The customer's M-PESA balance was too low for this payment.",
				action:
					"Show the customer message and offer a new attempt once the buyer has topped up M-PESA.",
				agent: {
					retry: "new_attempt",
					needs_customer: true,
					instruction:
						"Confirm a new attempt on this payment intent with POST /payment_intents/:id/confirm when the buyer asks to pay again.",
				},
				url: "https://senly.dev/docs/errors/insufficient-funds",
				provider_code: "1",
				timestamp: "2030-01-01T00:00:00.000Z",
			},
			definition: {
				code: "insufficient_funds",
				type: "PAYMENT_ERROR",
				statusCode: 402,
				message: "The customer's M-PESA balance was too low for this payment.",
				action:
					"Show the customer message and offer a new attempt once the buyer has topped up M-PESA.",
				agent: {
					retry: "new_attempt",
					needs_customer: true,
					instruction:
						"Confirm a new attempt on this payment intent with POST /payment_intents/:id/confirm when the buyer asks to pay again.",
				},
				customerMessage:
					"The M-PESA balance is too low for this payment. Top up M-PESA, then try again.",
				url: "https://senly.dev/docs/errors/insufficient-funds",
			},
			unmapped: false,
		});
	});

	it("gives an unmapped code the provider's fallback and flags it", () => {
		const mapped = providerPaymentError(
			"collect",
			"unmapped-provider-code",
			AT,
			MPESA_ERROR_SOURCE,
		);

		expect(mapped.unmapped).toBe(true);
		expect(mapped.error).toMatchObject({
			type: "api_error",
			code: "unknown_error",
			provider_code: "unmapped-provider-code",
		});
		expect(mapped.definition.statusCode).toBe(500);
	});

	it("reads the code map of the operation the result came from", () => {
		expect(
			providerPaymentError("payout", "1", AT, MPESA_ERROR_SOURCE).error.code,
		).toBe("payout_insufficient_balance");
		expect(
			providerPaymentError("balance", "21", AT, MPESA_ERROR_SOURCE).error.code,
		).toBe("account_balance_initiator_rejected");
	});

	it("words core outcome codes for another network and leaves out M-PESA's own codes", () => {
		const otherNetwork: PaymentErrorSource = {
			networkName: "Airtel Money",
			errors: {
				codes: {
					collect: new Map([["E1", "insufficient_funds"]]),
					refund: new Map([["R1", "reversal_not_accepted"]]),
					payout: new Map([["P1", "payout_recipient_rejected"]]),
					balance: new Map([["B1", "account_balance_not_accepted"]]),
				},
				fallback: "unknown_error",
			},
		};

		expect(
			providerPaymentError("collect", "E1", AT, otherNetwork).error.message,
		).toBe("The customer's Airtel Money balance was too low for this payment.");
		expect(customerPaymentMessage("insufficient_funds", otherNetwork)).toBe(
			"The Airtel Money balance is too low for this payment. Top up Airtel Money, then try again.",
		);
		expect(
			providerPaymentError("refund", "R1", AT, otherNetwork).error.message,
		).toBe("Airtel Money did not accept the reversal request.");
		expect(
			providerPaymentError("payout", "P1", AT, otherNetwork).error.message,
		).toBe(
			"Airtel Money rejected the phone number that should receive the payout.",
		);
		expect(
			providerPaymentError("balance", "B1", AT, otherNetwork).error.code,
		).toBe("account_balance_not_accepted");
		expect(
			paymentErrorFor("invalid_request_payload", AT, otherNetwork),
		).toMatchObject({
			code: "unknown_error",
			message: "Airtel Money returned a result code Senly does not recognise.",
		});
	});
});
