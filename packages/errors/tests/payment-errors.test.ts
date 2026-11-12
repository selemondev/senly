import { PaymentProviders } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	createPaymentError,
	customerPaymentMessage,
	paymentErrorFor,
} from "../src/index.js";
import { DARAJA_ERROR_CODES } from "../src/providers/daraja/error-codes.js";
import { DARAJA_ERROR_REGISTRY } from "../src/providers/daraja/registry.js";

const AT = new Date("2030-01-01T00:00:00.000Z");

const DARAJA_RAW_TEXT = [
	"DS timeout",
	"user cannot be reached",
	"Request cancelled by user",
	"Request Cancelled by user",
	"The balance is insufficient",
	"Invalid PhoneNumber",
	"Unable to lock subscriber",
	"Spike arrest",
	"Unknown error.",
	"Transaction timed out.",
];

describe("payment errors from Daraja result codes", () => {
	it.each([...DARAJA_ERROR_CODES.keys()])(
		"builds a full Senly error for Daraja code %s",
		(providerCode) => {
			const error = createPaymentError(
				PaymentProviders.DARAJA,
				providerCode,
				AT,
			);

			expect(error.code).toBe(DARAJA_ERROR_CODES.get(providerCode));
			expect(error.provider_code).toBe(providerCode);
			expect(error.timestamp).toBe(AT.toISOString());
			for (const field of [
				error.type,
				error.code,
				error.message,
				error.action,
				error.url,
			]) {
				expect(field.trim()).not.toBe("");
			}
			const customer = customerPaymentMessage(error.code);
			const text = [error.message, error.action, customer].join(" ");
			for (const raw of DARAJA_RAW_TEXT) {
				expect(text).not.toContain(raw);
			}
			expect(text).not.toContain(providerCode);
		},
	);

	it("gives every registry entry a message, an action and a customer message that end in a full stop", () => {
		for (const entry of Object.values(DARAJA_ERROR_REGISTRY)) {
			for (const sentence of [
				entry.message,
				entry.action,
				entry.customerMessage,
			]) {
				expect(sentence, entry.code).toMatch(/^[A-Z].*\.$/);
				expect(sentence, entry.code).not.toMatch(/\b(you|your|we|our)\b/i);
				expect(sentence, entry.code).not.toContain("!");
			}
		}
	});

	it("links every registry entry to its page in the error reference", () => {
		for (const [key, entry] of Object.entries(DARAJA_ERROR_REGISTRY)) {
			expect(entry.code).toBe(key);
			expect(entry.url).toBe(
				`https://senly.app/docs/errors/${key.replaceAll("_", "-")}`,
			);
		}
	});

	it("maps 1037 to customer_unreachable with plain messages", () => {
		const error = createPaymentError(PaymentProviders.DARAJA, 1037, AT);

		expect(error).toEqual({
			type: "payment_error",
			code: "customer_unreachable",
			message:
				"M-PESA could not reach the phone, or the customer did not enter a PIN in time.",
			action:
				"Show the customer message on the checkout screen and offer a new payment.",
			agent: {
				retry: "new_payment",
				needs_customer: true,
				instruction:
					"Do not confirm this payment intent again; create a new payment intent with POST /payment_intents when the buyer asks to pay again.",
			},
			url: "https://senly.app/docs/errors/customer-unreachable",
			provider_code: "1037",
			timestamp: AT.toISOString(),
		});
		expect(customerPaymentMessage(error.code)).toBe(
			"The phone did not respond to the payment request. Check that it is on and has network, then try again.",
		);
	});

	it("maps 1032 to transaction_cancelled", () => {
		const error = createPaymentError(PaymentProviders.DARAJA, "1032", AT);

		expect(error).toMatchObject({
			code: "transaction_cancelled",
			message: "The customer cancelled the M-PESA prompt on the phone.",
			action:
				"Show the customer message and let the buyer start a new payment.",
			agent: { retry: "new_payment", needs_customer: true },
			provider_code: "1032",
		});
		expect(customerPaymentMessage(error.code)).toBe(
			"The payment was cancelled on the phone. Start the payment again to pay.",
		);
	});

	it.each([
		["429", "rate_limit_exceeded"],
		["500", "internal_server_error"],
		["502", "provider_unavailable"],
		["503", "provider_unavailable"],
		["504", "provider_timeout"],
	])("maps HTTP status %s to %s", (status, code) => {
		expect(
			createPaymentError(PaymentProviders.DARAJA, status, AT),
		).toMatchObject({ code, provider_code: status });
	});

	it("tells an agent to wait 60 seconds after an M-PESA rate limit", () => {
		expect(
			createPaymentError(PaymentProviders.DARAJA, "429", AT),
		).toMatchObject({
			action:
				"Wait 60 seconds before sending more requests; check the payment status before charging again.",
			agent: {
				retry: "after_wait",
				wait_seconds: 60,
				needs_customer: false,
			},
		});
	});

	it("tells an agent to fix the Daraja keys after rejected credentials", () => {
		expect(
			createPaymentError(PaymentProviders.DARAJA, "400.008.01", AT).agent,
		).toEqual({
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; correct DARAJA_CONSUMER_KEY and DARAJA_CONSUMER_SECRET for this environment, then confirm the payment intent again with POST /payment_intents/:id/confirm.",
		});
	});

	it.each([
		["8", "merchant_balance_limit_exceeded"],
		["1025", "invalid_request_payload"],
		["2028", "invalid_request_payload"],
		["8006", "customer_pin_locked"],
		["SFC_IC0003", "invalid_request_payload"],
	])("maps the STK final result code %s to %s", (code, expected) => {
		expect(createPaymentError(PaymentProviders.DARAJA, code, AT).code).toBe(
			expected,
		);
	});

	it("keeps the raw code of an unknown Daraja result", () => {
		const error = createPaymentError(PaymentProviders.DARAJA, " 7777 ", AT);

		expect(error).toMatchObject({
			type: "api_error",
			code: "unknown_error",
			message: "M-PESA returned a result code Senly does not recognise.",
			provider_code: "7777",
		});
		expect(error.action).toContain("provider_code");
	});
});

describe("payment errors without a provider code", () => {
	it("describes a Senly code from the registry", () => {
		expect(paymentErrorFor("payment_status_unknown", AT)).toEqual({
			type: "provider_error",
			code: "payment_status_unknown",
			message: DARAJA_ERROR_REGISTRY.payment_status_unknown.message,
			action: DARAJA_ERROR_REGISTRY.payment_status_unknown.action,
			agent: {
				retry: "none",
				needs_customer: false,
				instruction:
					"Check GET /payment_intents/:id until it reaches a final state; never charge again while PROCESSING.",
			},
			url: "https://senly.app/docs/errors/payment-status-unknown",
			provider_code: null,
			timestamp: AT.toISOString(),
		});
	});

	it("keeps a provider code when one is given", () => {
		expect(paymentErrorFor("payment_status_unknown", AT, "4999")).toMatchObject(
			{ provider_code: "4999" },
		);
	});
});

describe("customerPaymentMessage", () => {
	it.each([null, "PAYMENT_INITIATION_FAILED", "connect ECONNREFUSED"])(
		"answers %s with the generic message",
		(code) => {
			expect(customerPaymentMessage(code)).toBe(
				"The payment did not go through. Try again.",
			);
		},
	);
});
