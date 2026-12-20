import { describe, expect, it } from "vitest";

import {
	API_ERROR_GUIDANCE,
	CHECKOUT_PROMPT_PENDING_GUIDANCE,
	CHECKOUT_SESSION_NOT_PAYABLE_REASONS,
	checkoutSessionNotPayableGuidance,
	guidanceForErrorCode,
	MPESA_ERROR_SOURCE,
	PAY_LINK_PROMPT_PENDING_GUIDANCE,
	PAY_LINK_UNAVAILABLE_REASONS,
	payLinkUnavailableGuidance,
	paymentPromptLimitGuidance,
	rateLimitGuidance,
} from "../src/index.js";
import type { AgentGuidance, ErrorGuidance } from "../src/types/index.js";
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

const expectCompleteGuidance = (guidance: ErrorGuidance, code: string) => {
	expect(guidance.action, code).toMatch(/^[A-Z].*\.$/);
	expect(guidance.action, code).not.toMatch(/\b(you|your|we|our)\b/i);
	expect(guidance.action, code).not.toMatch(BANNED);
	expectCompleteAgent(guidance.agent, code);
};

describe("error guidance", () => {
	it("gives every registry entry a complete agent block", () => {
		for (const entry of Object.values(MPESA_DEFINITIONS)) {
			expectCompleteAgent(entry.agent, entry.code);
		}
	});

	it("gives every API error code an action and a complete agent block", () => {
		for (const [code, guidance] of Object.entries(API_ERROR_GUIDANCE)) {
			expectCompleteGuidance(guidance, code);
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

	it("names the wait in a rate limit and a prompt limit", () => {
		for (const guidance of [
			rateLimitGuidance(42),
			paymentPromptLimitGuidance(42),
		]) {
			expectCompleteGuidance(guidance, "429");
			expect(guidance.agent).toMatchObject({
				retry: "after_wait",
				wait_seconds: 42,
			});
		}
		expect(paymentPromptLimitGuidance(42).action).not.toBe(
			rateLimitGuidance(42).action,
		);
	});

	it("gives every checkout refusal reason an action and a complete agent block", () => {
		for (const reason of CHECKOUT_SESSION_NOT_PAYABLE_REASONS) {
			const guidance =
				reason === "expired"
					? checkoutSessionNotPayableGuidance({
							reason,
							expiredAt: new Date("2030-01-01T00:00:00Z"),
						})
					: checkoutSessionNotPayableGuidance({ reason });
			expectCompleteGuidance(guidance, reason);
		}
		expectCompleteGuidance(CHECKOUT_PROMPT_PENDING_GUIDANCE, "checkout");
	});

	it("gives every payment link refusal reason an action and a complete agent block", () => {
		for (const reason of PAY_LINK_UNAVAILABLE_REASONS) {
			expectCompleteGuidance(payLinkUnavailableGuidance(reason), reason);
		}
		expectCompleteGuidance(PAY_LINK_PROMPT_PENDING_GUIDANCE, "pay link");
	});

	it("treats completion as final without claiming that the buyer paid", () => {
		const { action, agent } = checkoutSessionNotPayableGuidance({
			reason: "complete",
		});
		expect(action).toContain("complete");
		expect(action).not.toContain("paid");
		expect(agent.instruction).not.toContain("paid");
		expect(agent).toMatchObject({ retry: "none", needs_customer: false });
	});

	it("names the time an expired checkout session closed", () => {
		expect(
			checkoutSessionNotPayableGuidance({
				reason: "expired",
				expiredAt: new Date("2030-01-01T00:00:00Z"),
			}).agent,
		).toEqual({
			retry: "none",
			needs_customer: false,
			instruction:
				"Create a new checkout session; this one expired at 2030-01-01T00:00:00.000Z.",
		});
	});

	it("sends a checkout pay on a second phone to the public session until the first payment is final", () => {
		expect(CHECKOUT_PROMPT_PENDING_GUIDANCE.agent).toEqual({
			retry: "none",
			needs_customer: false,
			instruction:
				"Poll GET /checkout/sessions/public/:token until payment.status is SUCCEEDED, FAILED or CANCELED; pay again only after FAILED or CANCELED.",
		});
	});

	it("sends a payment link pay on a second phone to the attempt endpoint", () => {
		expect(PAY_LINK_PROMPT_PENDING_GUIDANCE.agent).toMatchObject({
			retry: "after_wait",
			wait_seconds: 60,
		});
		expect(PAY_LINK_PROMPT_PENDING_GUIDANCE.agent.instruction).toContain(
			"GET /pay/:token/attempt",
		);
	});
});
