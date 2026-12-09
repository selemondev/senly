import { ApiError } from "@senly/errors";
import { AgentOrderStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	agentOrderLifecycle,
	canTransitionAgentOrder,
	transitionAgentOrder,
} from "../../src/agent_order/agent_order.transition.machine.js";

describe("transitionAgentOrder", () => {
	it("keeps an order awaiting approval until the quorum is reached", () => {
		expect(
			transitionAgentOrder(AgentOrderStatus.REQUIRES_APPROVAL, {
				type: "APPROVE",
			}),
		).toBe(AgentOrderStatus.REQUIRES_APPROVAL);
		expect(
			transitionAgentOrder(AgentOrderStatus.REQUIRES_APPROVAL, {
				type: "APPROVE",
				quorumReached: true,
			}),
		).toBe(AgentOrderStatus.APPROVED);
	});

	it("moves an approved order through checkout to completion", () => {
		expect(
			transitionAgentOrder(AgentOrderStatus.APPROVED, {
				type: "CREATE_CHECKOUT",
			}),
		).toBe(AgentOrderStatus.CHECKOUT_CREATED);
		expect(
			transitionAgentOrder(AgentOrderStatus.CHECKOUT_CREATED, {
				type: "CREATE_CHECKOUT",
			}),
		).toBe(AgentOrderStatus.CHECKOUT_CREATED);
		expect(
			transitionAgentOrder(AgentOrderStatus.CHECKOUT_CREATED, {
				type: "COMPLETE",
			}),
		).toBe(AgentOrderStatus.COMPLETED);
	});

	it("rejects and expires an order only before checkout", () => {
		expect(agentOrderLifecycle.sources({ type: "REJECT" })).toEqual([
			AgentOrderStatus.REQUIRES_APPROVAL,
			AgentOrderStatus.APPROVED,
		]);
		expect(agentOrderLifecycle.sources({ type: "EXPIRE" })).toEqual([
			AgentOrderStatus.REQUIRES_APPROVAL,
			AgentOrderStatus.APPROVED,
		]);
		expect(agentOrderLifecycle.sources({ type: "APPROVE" })).toEqual([
			AgentOrderStatus.REQUIRES_APPROVAL,
		]);
		expect(agentOrderLifecycle.sources({ type: "CREATE_CHECKOUT" })).toEqual([
			AgentOrderStatus.APPROVED,
			AgentOrderStatus.CHECKOUT_CREATED,
		]);
		expect(agentOrderLifecycle.sources({ type: "COMPLETE" })).toEqual([
			AgentOrderStatus.CHECKOUT_CREATED,
		]);
	});

	it("cancels an approved order or an order with an open checkout", () => {
		expect(agentOrderLifecycle.sources({ type: "CANCEL" })).toEqual([
			AgentOrderStatus.APPROVED,
			AgentOrderStatus.CHECKOUT_CREATED,
		]);
		expect(
			transitionAgentOrder(AgentOrderStatus.APPROVED, { type: "CANCEL" }),
		).toBe(AgentOrderStatus.CANCELED);
	});

	it("throws INVALID_STATUS_TRANSITION from a final status", () => {
		for (const status of [
			AgentOrderStatus.COMPLETED,
			AgentOrderStatus.REJECTED,
			AgentOrderStatus.CANCELED,
			AgentOrderStatus.EXPIRED,
		]) {
			try {
				transitionAgentOrder(status, { type: "EXPIRE" });
				throw new Error("expected to throw");
			} catch (error) {
				expect(error).toBeInstanceOf(ApiError);
				if (!(error instanceof ApiError)) throw error;
				expect(error.errorCode).toBe("INVALID_STATUS_TRANSITION");
				expect(error.statusCode).toBe(409);
			}
		}
	});
});

describe("canTransitionAgentOrder", () => {
	it("refuses checkout before approval and completion before checkout", () => {
		expect(
			canTransitionAgentOrder(AgentOrderStatus.REQUIRES_APPROVAL, {
				type: "CREATE_CHECKOUT",
			}),
		).toBe(false);
		expect(
			canTransitionAgentOrder(AgentOrderStatus.APPROVED, { type: "COMPLETE" }),
		).toBe(false);
		expect(
			canTransitionAgentOrder(AgentOrderStatus.CHECKOUT_CREATED, {
				type: "EXPIRE",
			}),
		).toBe(false);
	});
});
