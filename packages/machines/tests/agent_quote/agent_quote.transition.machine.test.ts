import { ApiError } from "@senly/errors";
import { AgentQuoteStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	agentQuoteLifecycle,
	canTransitionAgentQuote,
	transitionAgentQuote,
} from "../../src/agent_quote/agent_quote.transition.machine.js";

describe("transitionAgentQuote", () => {
	it("accepts or expires an open quote", () => {
		expect(
			transitionAgentQuote(AgentQuoteStatus.OPEN, { type: "ACCEPT" }),
		).toBe(AgentQuoteStatus.ACCEPTED);
		expect(
			transitionAgentQuote(AgentQuoteStatus.OPEN, { type: "EXPIRE" }),
		).toBe(AgentQuoteStatus.EXPIRED);
		expect(agentQuoteLifecycle.sources({ type: "ACCEPT" })).toEqual([
			AgentQuoteStatus.OPEN,
		]);
		expect(agentQuoteLifecycle.sources({ type: "EXPIRE" })).toEqual([
			AgentQuoteStatus.OPEN,
		]);
	});

	it("throws INVALID_STATUS_TRANSITION once the quote is closed", () => {
		for (const status of [
			AgentQuoteStatus.ACCEPTED,
			AgentQuoteStatus.EXPIRED,
			AgentQuoteStatus.CANCELED,
		]) {
			expect(canTransitionAgentQuote(status, { type: "ACCEPT" })).toBe(false);
			try {
				transitionAgentQuote(status, { type: "ACCEPT" });
				throw new Error("expected to throw");
			} catch (error) {
				expect(error).toBeInstanceOf(ApiError);
				if (!(error instanceof ApiError)) throw error;
				expect(error.errorCode).toBe("INVALID_STATUS_TRANSITION");
			}
		}
	});

	it("cancels an open quote", () => {
		expect(
			transitionAgentQuote(AgentQuoteStatus.OPEN, { type: "CANCEL" }),
		).toBe(AgentQuoteStatus.CANCELED);
		expect(agentQuoteLifecycle.sources({ type: "CANCEL" })).toEqual([
			AgentQuoteStatus.OPEN,
		]);
	});
});
