import { ApiError } from "@senly/errors";
import { AgentOrderStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	getCompletedAgentOrderUpdate,
	getExpiredAgentOrderUpdate,
	getRejectedAgentOrderUpdate,
} from "@/core/agents/order-state-machine";
import type { AgentOrderRecord } from "@/core/types/context";

const order = (status: AgentOrderStatus) =>
	// SAFETY: the transition helpers read only `status` and `required_approvals`.
	({ status, required_approvals: 1 }) as AgentOrderRecord;

const refusalCode = (run: () => unknown) => {
	try {
		run();
		return "allowed";
	} catch (error) {
		return error instanceof ApiError ? error.errorCode : String(error);
	}
};

describe("agent order transitions out of a final status", () => {
	test("a rejected, expired or completed order refuses the same move again", () => {
		expect({
			reject: refusalCode(() =>
				getRejectedAgentOrderUpdate(order(AgentOrderStatus.REJECTED), {
					rejected_by_id: "operator-2",
					reason: "Second reviewer overwrites the first",
				}),
			),
			expire: refusalCode(() =>
				getExpiredAgentOrderUpdate(order(AgentOrderStatus.EXPIRED)),
			),
			complete: refusalCode(() =>
				getCompletedAgentOrderUpdate(order(AgentOrderStatus.COMPLETED)),
			),
		}).toEqual({
			reject: "AGENT_ORDER_INVALID_STATE_TRANSITION",
			expire: "AGENT_ORDER_INVALID_STATE_TRANSITION",
			complete: "AGENT_ORDER_INVALID_STATE_TRANSITION",
		});
	});
});
