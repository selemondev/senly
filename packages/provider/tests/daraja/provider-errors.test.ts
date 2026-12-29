import {
	customerPaymentMessage,
	type PaymentErrorSource,
	paymentErrorFor,
	providerPaymentError,
} from "@senly/errors";
import { normalizeProviderErrorCode } from "@senly/errors/utils";
import { describe, expect, it } from "vitest";

import { daraja, MPESA_ERROR_SOURCE } from "../../src/daraja/index.js";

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

it("Daraja uses one registered error catalog for all four operations", () => {
	const provider = daraja();
	expect(provider.errorFor("collect", " 1032 ")?.providerCode).toBe("1032");
	expect(provider.errorFor("refund", 1032)?.providerCode).toBeUndefined();
	expect(
		provider.errorFor("collect", "unmapped")?.providerCode,
	).toBeUndefined();
	expect(provider.errorFor("collect", 1032)).toMatchObject({
		providerId: "daraja",
		code: "transaction_cancelled",
		statusCode: 402,
		customerMessage:
			"The payment was cancelled on the phone. Start the payment again to pay.",
	});
	expect(provider.errorFor("collect", " 1037 ")?.code).toBe(
		"customer_unreachable",
	);
	expect(provider.errorFor("collect", "400.008.01")?.code).toBe(
		"invalid_credentials",
	);
	expect(provider.errorFor("collect", "2001")?.code).toBe("invalid_pin");
	expect(provider.errorFor("refund", "2001")?.code).toBe("initiator_rejected");
	expect(provider.errorFor("payout", "2001")?.code).toBe(
		"payout_initiator_rejected",
	);
	expect(provider.errorFor("balance", "2001")?.code).toBe(
		"account_balance_initiator_rejected",
	);
	expect(provider.errorFor("refund", 1032)?.code).toBe("unknown_error");
});

describe("Daraja result code mapping", () => {
	it.each([
		["collect", "26", "provider_unavailable"],
		["collect", "100000001", "provider_unavailable"],
		["collect", "404.001.01", "resource_not_found"],
		["collect", "405.001", "internal_server_error"],
		["refund", "11", "reversal_not_accepted"],
		["refund", "2006", "reversal_not_accepted"],
		["refund", "2028", "initiator_rejected"],
		["refund", 21, "initiator_rejected"],
		["balance", "21", "account_balance_initiator_rejected"],
	] as const)("maps %s result %s to %s", (operation, raw, expected) => {
		expect(
			providerPaymentError(operation, raw, AT, MPESA_ERROR_SOURCE).error.code,
		).toBe(expected);
	});

	it("maps STK ResultCode 2001 to invalid_pin", () => {
		const error = providerPaymentError(
			"collect",
			"2001",
			AT,
			MPESA_ERROR_SOURCE,
		);
		expect(error.error.code).toBe("invalid_pin");
		expect(error.definition.statusCode).toBe(402);
		expect(error.definition.type).toBe("PAYMENT_ERROR");
		expect(error.error.action).toBe(
			"Show the customer message and offer a new attempt.",
		);
		expect(error.error.url).toBe("https://senly.dev/docs/errors/invalid-pin");
	});

	it("maps the Daraja invalid phone code 400.002.02 to invalid_phone_number", () => {
		const error = providerPaymentError(
			"collect",
			"400.002.02",
			AT,
			MPESA_ERROR_SOURCE,
		);
		expect(error.error.code).toBe("invalid_phone_number");
		expect(error.definition.statusCode).toBe(400);
	});

	it("maps the STK Push and Reversal invalid token code 404.001.03 to invalid_access_token", () => {
		const error = providerPaymentError(
			"collect",
			"404.001.03",
			AT,
			MPESA_ERROR_SOURCE,
		);
		expect(error.error.code).toBe("invalid_access_token");
		expect(error.definition.statusCode).toBe(401);
		expect(error.error.provider_code).toBe("404.001.03");
	});

	it("maps 500.001.1001 to transaction_in_progress with a 60 second wait", () => {
		const error = providerPaymentError(
			"collect",
			" 500.001.1001 ",
			AT,
			MPESA_ERROR_SOURCE,
		);
		expect(error.error.code).toBe("transaction_in_progress");
		expect(error.definition.statusCode).toBe(409);
		expect(error.error.agent).toMatchObject({
			retry: "after_wait",
			wait_seconds: 60,
		});
		expect(error.error.provider_code).toBe("500.001.1001");
	});

	it.each(["404.001.031", "500.001.100", "500.001"])(
		"leaves the near-miss code %s as unknown_error",
		(code) => {
			expect(
				providerPaymentError("collect", code, AT, MPESA_ERROR_SOURCE).error
					.code,
			).toBe("unknown_error");
		},
	);
});
