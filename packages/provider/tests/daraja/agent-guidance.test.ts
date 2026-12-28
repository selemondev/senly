import {
	API_ERROR_GUIDANCE,
	guidanceForErrorCode,
	paymentErrorDefinitionFor,
} from "@senly/errors";
import type { AgentGuidance } from "@senly/errors/types";
import { describe, expect, it } from "vitest";

import {
	DARAJA_API_ERROR_CODES,
	darajaApiErrors,
	darajaErrors,
	MPESA_ERROR_SOURCE,
} from "../../src/daraja";
import { MPESA_DEFINITIONS } from "./fixtures/mpesa-definitions.js";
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

describe("Daraja error guidance", () => {
	it("guides Paybill verification through the supported Pull settings", () => {
		const { action } = darajaApiErrors.verificationUnavailable();
		expect(action).toContain("DARAJA_C2B_ENABLED=true");
		expect(action).toContain("DARAJA_C2B_VERIFICATION=pull");
	});

	it("gives every registry entry a complete agent block", () => {
		for (const entry of Object.values(MPESA_DEFINITIONS)) {
			expectCompleteAgent(entry.agent, entry.code);
		}
	});

	it("never tells the reader to ask or tell the customer", () => {
		for (const entry of Object.values(MPESA_DEFINITIONS)) {
			expect(entry.action, entry.code).not.toMatch(BANNED);
			expect(entry.message, entry.code).not.toMatch(BANNED);
		}
	});

	it.each([
		["insufficient_funds", "new_attempt", true],
		["rate_limit_exceeded", "after_wait", false],
		["provider_unavailable", "after_wait", false],
		["invalid_credentials", "none", false],
		["payment_status_unknown", "none", false],
		["unknown_error", "none", false],
	] as const)("sends %s to %s", (code, retry, needsCustomer) => {
		expect(MPESA_DEFINITIONS[code]?.agent).toMatchObject({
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
		...paymentErrorDefinitionFor("transaction_cancelled", MPESA_ERROR_SOURCE),
		providerId: "daraja",
	};
	expect(darajaErrors.transactionCancelled()).toEqual(cancelled);
	expect(darajaErrors.resolve("collect", 1032)).toEqual(cancelled);
	expect(darajaErrors.resolve("refund", "unmapped")).toEqual({
		...paymentErrorDefinitionFor("unknown_error", MPESA_ERROR_SOURCE),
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
