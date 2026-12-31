import {
	API_ERROR_GUIDANCE,
	PAYMENT_ERROR_DEFINITIONS,
	type PaymentErrorCode,
	type PaymentErrorDefinition,
	customerPaymentMessage,
	guidanceForErrorCode,
	paymentErrorDefinitionFor,
	paymentErrorFor,
	providerPaymentError,
} from "@senly/errors";
import type { AgentGuidance } from "@senly/errors/types";
import { describe, expect, it } from "vitest";

import {
	DARAJA_API_ERROR_CODES,
	MPESA_ERROR_DEFINITIONS,
	MPESA_ERROR_SOURCE,
	MPESA_PROVIDER_ERRORS,
	darajaApiErrors,
	darajaErrors,
} from "../../src/daraja/index.js";
import SERVED from "./fixtures/mpesa-served-errors.json";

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
	it.each([...darajaErrors.codes.collect.keys()])(
		"builds a full Senly error for Daraja code %s",
		(providerCode) => {
			const error = providerPaymentError(
				"collect",
				providerCode,
				AT,
				MPESA_ERROR_SOURCE,
			).error;

			expect(error.code).toBe(darajaErrors.codes.collect.get(providerCode));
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
			const customer = customerPaymentMessage(error.code, MPESA_ERROR_SOURCE);
			const text = [error.message, error.action, customer].join(" ");
			for (const raw of DARAJA_RAW_TEXT) {
				expect(text).not.toContain(raw);
			}
			expect(text).not.toContain(providerCode);
		},
	);

	it("maps 1037 to customer_unreachable with plain messages", () => {
		const error = providerPaymentError(
			"collect",
			1037,
			AT,
			MPESA_ERROR_SOURCE,
		).error;

		expect(error).toEqual({
			type: "payment_error",
			code: "customer_unreachable",
			message:
				"M-PESA could not reach the phone, or the customer did not enter a PIN in time.",
			action:
				"Show the customer message on the checkout screen and offer a new attempt.",
			agent: {
				retry: "new_attempt",
				needs_customer: true,
				instruction:
					"Confirm a new attempt on this payment intent with POST /payment_intents/:id/confirm when the buyer asks to pay again.",
			},
			url: "https://senly.dev/docs/errors/customer-unreachable",
			provider_code: "1037",
			timestamp: AT.toISOString(),
		});
		expect(customerPaymentMessage(error.code, MPESA_ERROR_SOURCE)).toBe(
			"The phone did not respond to the payment request. Check that it is on and has network, then try again.",
		);
	});

	it("maps 1032 to transaction_cancelled", () => {
		const error = providerPaymentError(
			"collect",
			"1032",
			AT,
			MPESA_ERROR_SOURCE,
		).error;

		expect(error).toMatchObject({
			code: "transaction_cancelled",
			message: "The customer cancelled the M-PESA prompt on the phone.",
			action:
				"Show the customer message and let the buyer start a new attempt.",
			agent: { retry: "new_attempt", needs_customer: true },
			provider_code: "1032",
		});
		expect(customerPaymentMessage(error.code, MPESA_ERROR_SOURCE)).toBe(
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
			providerPaymentError("collect", status, AT, MPESA_ERROR_SOURCE).error,
		).toMatchObject({ code, provider_code: status });
	});

	it("tells an agent to wait 60 seconds after an M-PESA rate limit", () => {
		expect(
			providerPaymentError("collect", "429", AT, MPESA_ERROR_SOURCE).error,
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
			providerPaymentError("collect", "400.008.01", AT, MPESA_ERROR_SOURCE)
				.error.agent,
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
		expect(
			providerPaymentError("collect", code, AT, MPESA_ERROR_SOURCE).error.code,
		).toBe(expected);
	});

	it("keeps the raw code of an unknown Daraja result", () => {
		const error = providerPaymentError(
			"collect",
			" 7777 ",
			AT,
			MPESA_ERROR_SOURCE,
		).error;

		expect(error).toMatchObject({
			type: "api_error",
			code: "unknown_error",
			message: "M-PESA returned a result code Senly does not recognise.",
			provider_code: "7777",
		});
		expect(error.action).toContain("provider_code");
	});
});

describe("customerPaymentMessage", () => {
	it.each([null, "PAYMENT_INITIATION_FAILED", "connect ECONNREFUSED"])(
		"answers %s with the generic message",
		(code) => {
			expect(customerPaymentMessage(code, MPESA_ERROR_SOURCE)).toBe(
				"The payment did not go through. Try again.",
			);
		},
	);
});

const RETRIES = [
	"same_request",
	"new_attempt",
	"new_request",
	"after_wait",
	"none",
];
const BANNED = /customer to|ask the|tell the|check their/i;

const expectCompleteAgent = (agent: AgentGuidance, code: string) => {
	expect(RETRIES, code).toContain(agent.retry);
	expect([true, false], code).toContain(agent.needs_customer);
	expect(agent.instruction, code).toMatch(/^[A-Z].*\.$/);
	expect(agent.instruction, code).not.toMatch(/\b(you|your|we|our)\b/i);
	expect(agent.instruction, code).not.toMatch(BANNED);
	if (agent.retry === "after_wait") {
		expect(agent.wait_seconds, code).toBeGreaterThan(0);
		expect(Number.isInteger(agent.wait_seconds), code).toBe(true);
	} else {
		expect(agent, code).not.toHaveProperty("wait_seconds");
	}
};

const providerCodes = {
	invalid_request_payload: true,
	missing_parameter: true,
	payment_status_unknown: true,
	provider_outcome_unknown: true,
	resource_not_found: true,
	urls_already_registered: true,
} satisfies Record<Exclude<keyof typeof SERVED, PaymentErrorCode>, true>;

const ENVELOPE_TYPE = {
	INVALID_REQUEST_ERROR: "invalid_request_error",
	PAYMENT_ERROR: "payment_error",
	AUTHENTICATION_ERROR: "authentication_error",
	RATE_LIMIT_ERROR: "rate_limit_error",
	PROVIDER_ERROR: "provider_error",
	API_ERROR: "api_error",
} as const;

describe("M-PESA payment errors", () => {
	it("assigns each published error to one catalog and keeps network-specific codes in Daraja", () => {
		const core = Object.keys(PAYMENT_ERROR_DEFINITIONS);
		const provider = Object.keys(MPESA_ERROR_DEFINITIONS);
		expect(provider.sort()).toEqual(Object.keys(providerCodes).sort());
		expect([...core, ...provider].sort()).toEqual(Object.keys(SERVED).sort());
	});
	it.each(["refund", "payout", "balance"] as const)(
		"maps every M-PESA %s result to a core outcome code",
		(context) => {
			for (const code of MPESA_PROVIDER_ERRORS.codes[context].values()) {
				expect(Object.hasOwn(PAYMENT_ERROR_DEFINITIONS, code)).toBe(true);
			}
		},
	);

	it("names a network in core wording only through {network}", () => {
		const text = JSON.stringify(PAYMENT_ERROR_DEFINITIONS);
		expect(text).not.toMatch(/M-PESA|Safaricom|Daraja|DARAJA|\btill\b|paybill/);
	});

	it.each(Object.entries(SERVED))(
		"serves the public error envelope and customer message for %s",
		(code, served) => {
			const catalog: Record<string, PaymentErrorDefinition> = Object.hasOwn(
				providerCodes,
				code,
			)
				? MPESA_ERROR_DEFINITIONS
				: PAYMENT_ERROR_DEFINITIONS;
			const owned = catalog[code];
			if (!owned) throw new Error("Missing catalog entry for " + code);
			expect(owned).toMatchObject({
				code,
				type: served.type,
				statusCode: served.statusCode,
			});
			for (const field of [
				owned.action,
				owned.agent.instruction,
				owned.customerMessage,
			])
				expect(field.length).toBeGreaterThan(0);
			const entry = paymentErrorDefinitionFor(code, MPESA_ERROR_SOURCE);
			expect(entry).toEqual(served);
			expect(entry.code).toBe(code);
			expect(entry.url).toBe(
				"https://senly.dev/docs/errors/" + code.replaceAll("_", "-"),
			);
			for (const sentence of [
				entry.message,
				entry.action,
				entry.customerMessage,
			]) {
				expect(sentence).toMatch(/^[A-Z].*\.$/);
				expect(sentence).not.toMatch(/\b(you|your|we|our)\b/i);
				expect(sentence).not.toContain("!");
			}
			expect(entry.action).not.toMatch(BANNED);
			expect(entry.message).not.toMatch(BANNED);
			expectCompleteAgent(entry.agent, code);
			const { type, ...error } = paymentErrorFor(
				code,
				AT,
				MPESA_ERROR_SOURCE,
				"7",
			);
			expect(Object.entries(ENVELOPE_TYPE)).toContainEqual([served.type, type]);
			expect(error).toEqual({
				code: served.code,
				message: served.message,
				action: served.action,
				agent: served.agent,
				url: served.url,
				provider_code: "7",
				timestamp: "2030-01-01T00:00:00.000Z",
			});
			expect(customerPaymentMessage(code, MPESA_ERROR_SOURCE)).toBe(
				served.customerMessage,
			);
		},
	);
});

describe("Daraja error guidance", () => {
	it("guides Paybill verification through the supported Pull settings", () => {
		const { action } = darajaApiErrors.verificationUnavailable();
		expect(action).toContain("DARAJA_C2B_ENABLED=true");
		expect(action).toContain("DARAJA_C2B_VERIFICATION=pull");
	});

	it.each([
		["insufficient_funds", "new_attempt", true],
		["rate_limit_exceeded", "after_wait", false],
		["provider_unavailable", "after_wait", false],
		["invalid_credentials", "none", false],
		["payment_status_unknown", "none", false],
		["unknown_error", "none", false],
	] as const)("sends %s to %s", (code, retry, needsCustomer) => {
		expect(
			paymentErrorDefinitionFor(code, MPESA_ERROR_SOURCE).agent,
		).toMatchObject({
			retry,
			needs_customer: needsCustomer,
		});
	});

	it("looks up a payment code only through a source and an API code without one", () => {
		expect(
			guidanceForErrorCode("customer_unreachable", MPESA_ERROR_SOURCE),
		).toEqual({
			action:
				"Show the customer message on the checkout screen and offer a new attempt.",
			agent: {
				retry: "new_attempt",
				needs_customer: true,
				instruction:
					"Confirm a new attempt on this payment intent with POST /payment_intents/:id/confirm when the buyer asks to pay again.",
			},
		});
		expect(guidanceForErrorCode("customer_unreachable")).toBeUndefined();
		expect(guidanceForErrorCode("SERVICE_UNAVAILABLE")).toBe(
			API_ERROR_GUIDANCE.SERVICE_UNAVAILABLE,
		);
	});

	it("has no guidance for a code without a next step", () => {
		expect(
			guidanceForErrorCode("NOT_A_SENLY_ERROR_CODE", MPESA_ERROR_SOURCE),
		).toBeUndefined();
	});
});

it("returns the full payment definition for named, mapped and fallback errors", () => {
	const cancelled = {
		...SERVED.transaction_cancelled,
		providerId: "daraja",
	};
	expect(darajaErrors.transactionCancelled()).toEqual(cancelled);
	expect(darajaErrors.resolve("collect", 1032)).toEqual(cancelled);
	expect(darajaErrors.resolve("refund", "unmapped")).toEqual({
		...SERVED.unknown_error,
		providerId: "daraja",
	});
});

it("keeps Daraja API codes and messages in sync with their factories", () => {
	const errors = [
		darajaApiErrors.credentialsRejected(),
		darajaApiErrors.invalidCallbackToken(),
		darajaApiErrors.invalidResponse(),
		darajaApiErrors.missingConfirmationInvoice(),
		darajaApiErrors.verificationUnavailable(),
	];
	for (const { code, message, action, agent } of errors) {
		const entry = DARAJA_API_ERROR_CODES[code];
		expect(String(entry)).toBe(code);
		expect(entry.message).toBe(message);
		expect(guidanceForErrorCode(code, MPESA_ERROR_SOURCE)).toEqual({
			action,
			agent,
		});
	}
	expect(darajaApiErrors.tokenFetchFailure().code).toBe(
		"[TOKEN_FETCH_FAILURE]",
	);
});

it("returns provider API guidance only for the matching source", () => {
	const { code, action } = darajaApiErrors.invalidCallbackToken();
	expect(guidanceForErrorCode(code)).toBeUndefined();
	expect(guidanceForErrorCode(code, MPESA_ERROR_SOURCE)).toMatchObject({
		action,
		agent: { retry: "none", needs_customer: false },
	});
	expect(
		guidanceForErrorCode(
			darajaApiErrors.tokenFetchFailure().code,
			MPESA_ERROR_SOURCE,
		)?.agent,
	).toMatchObject({ retry: "after_wait", wait_seconds: 30 });
});
