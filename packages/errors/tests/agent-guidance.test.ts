import { describe, expect, it } from "vitest";

import {
	API_ERROR_GUIDANCE,
	guidanceForErrorCode,
	paymentPromptLimitGuidance,
	rateLimitGuidance,
} from "../src/index.js";
import { DARAJA_ERROR_REGISTRY } from "../src/providers/daraja/registry.js";
import type { AgentGuidance, ErrorGuidance } from "../src/types/index.js";

const RETRIES = ["same_request", "new_payment", "after_wait", "none"];
const BANNED = /customer to|ask the|tell the|check their/i;

const expectCompleteAgent = (agent: AgentGuidance, code: string) => {
	expect(RETRIES, code).toContain(agent.retry);
	expect(typeof agent.needs_customer, code).toBe("boolean");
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
		for (const entry of Object.values(DARAJA_ERROR_REGISTRY)) {
			expectCompleteAgent(entry.agent, entry.code);
		}
	});

	it("gives every API error code an action and a complete agent block", () => {
		for (const [code, guidance] of Object.entries(API_ERROR_GUIDANCE)) {
			expectCompleteGuidance(guidance, code);
		}
	});

	it("never tells the reader to ask or tell the customer", () => {
		for (const entry of Object.values(DARAJA_ERROR_REGISTRY)) {
			expect(entry.action, entry.code).not.toMatch(BANNED);
			expect(entry.message, entry.code).not.toMatch(BANNED);
		}
	});

	it.each([
		["insufficient_funds", "new_payment", true],
		["rate_limit_exceeded", "after_wait", false],
		["provider_unavailable", "after_wait", false],
		["invalid_credentials", "none", false],
		["payment_status_unknown", "none", false],
		["unknown_error", "none", false],
	] as const)("sends %s to %s", (code, retry, needsCustomer) => {
		expect(DARAJA_ERROR_REGISTRY[code].agent).toMatchObject({
			retry,
			needs_customer: needsCustomer,
		});
	});

	it("looks up the action and agent block for a registry code and an API code", () => {
		expect(guidanceForErrorCode("customer_unreachable")).toEqual({
			action: DARAJA_ERROR_REGISTRY.customer_unreachable.action,
			agent: DARAJA_ERROR_REGISTRY.customer_unreachable.agent,
		});
		expect(guidanceForErrorCode("SERVICE_UNAVAILABLE")).toBe(
			API_ERROR_GUIDANCE.SERVICE_UNAVAILABLE,
		);
	});

	it("has no guidance for a code without a next step", () => {
		expect(guidanceForErrorCode("CUSTOMER_NOT_FOUND")).toBeUndefined();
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
});
