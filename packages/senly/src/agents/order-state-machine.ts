import { ApiError } from "@senly/errors";
import type { AgentOrderEvent } from "@senly/machines/agent_order/agent_order.machine";
import { agentOrderLifecycle } from "@senly/machines/agent_order/agent_order.transition.machine";
import { AgentOrderStatus } from "@senly/shared";

import { nowUnix } from "../context/clock";
import type { AgentOrderRecord } from "../types/context";

type AgentOrderUpdateInput = {
	status?: AgentOrderStatus;
	approved_at?: number | null;
	approved_by_type?: "human" | null;
	approved_by_id?: string | null;
	approval_count?: number;
	rejected_at?: number | null;
	rejected_by_type?: "human" | null;
	rejected_by_id?: string | null;
	rejection_reason?: string | null;
	checkout_session_id?: string | null;
	payment_intent_id?: string | null;
	invoice_id?: string | null;
};

export const AGENT_ORDER_APPROVE_SOURCES = agentOrderLifecycle.sources({
	type: "APPROVE",
});

export const AGENT_ORDER_REJECT_SOURCES = agentOrderLifecycle.sources({
	type: "REJECT",
});

export const AGENT_ORDER_CANCEL_SOURCES = agentOrderLifecycle.sources({
	type: "CANCEL",
});

export const AGENT_ORDER_EXPIRE_SOURCES = agentOrderLifecycle.sources({
	type: "EXPIRE",
});

export const AGENT_ORDER_CREATE_CHECKOUT_SOURCES = agentOrderLifecycle.sources({
	type: "CREATE_CHECKOUT",
});

export const AGENT_ORDER_COMPLETE_SOURCES = agentOrderLifecycle.sources({
	type: "COMPLETE",
});

const assertAgentOrderTransition = (
	currentStatus: AgentOrderStatus,
	event: AgentOrderEvent,
	nextStatus: AgentOrderStatus,
	context: string,
) => {
	if (agentOrderLifecycle.can(currentStatus, event)) {
		return;
	}

	throw new ApiError(
		`Agent order cannot transition from ${currentStatus} to ${nextStatus} during ${context}`,
		"AGENT_ORDER_INVALID_STATE_TRANSITION",
		409,
	);
};

export const agentOrderApprovalWindowElapsed = (
	order: Pick<AgentOrderRecord, "approval_expires_at">,
	now = nowUnix(),
) => order.approval_expires_at <= now;

export type InitialAgentOrderState = {
	status: AgentOrderStatus.REQUIRES_APPROVAL;
};

export const getInitialAgentOrderState = (): InitialAgentOrderState => ({
	status: AgentOrderStatus.REQUIRES_APPROVAL,
});

export const getAgentApprovalUpdate = (
	order: AgentOrderRecord,
	input: {
		approval_count: number;
		approved_by_id: string;
		approved_at?: number;
	},
): AgentOrderUpdateInput => {
	if (input.approval_count < order.required_approvals) {
		assertAgentOrderTransition(
			order.status,
			{ type: "APPROVE" },
			AgentOrderStatus.REQUIRES_APPROVAL,
			"agent order approval",
		);
		return { approval_count: input.approval_count };
	}

	assertAgentOrderTransition(
		order.status,
		{ type: "APPROVE", quorumReached: true },
		AgentOrderStatus.APPROVED,
		"agent order approval",
	);
	return {
		status: AgentOrderStatus.APPROVED,
		approval_count: input.approval_count,
		approved_at: input.approved_at ?? nowUnix(),
		approved_by_type: "human",
		approved_by_id: input.approved_by_id,
	};
};

export const getRejectedAgentOrderUpdate = (
	order: AgentOrderRecord,
	input: {
		rejected_by_id: string;
		reason: string;
		rejected_at?: number;
	},
): AgentOrderUpdateInput => {
	assertAgentOrderTransition(
		order.status,
		{ type: "REJECT" },
		AgentOrderStatus.REJECTED,
		"agent order rejection",
	);
	return {
		status: AgentOrderStatus.REJECTED,
		rejected_at: input.rejected_at ?? nowUnix(),
		rejected_by_type: "human",
		rejected_by_id: input.rejected_by_id,
		rejection_reason: input.reason,
	};
};

export const getCanceledAgentOrderUpdate = (
	order: AgentOrderRecord,
): AgentOrderUpdateInput => {
	assertAgentOrderTransition(
		order.status,
		{ type: "CANCEL" },
		AgentOrderStatus.CANCELED,
		"agent order cancellation",
	);
	return { status: AgentOrderStatus.CANCELED };
};

export const getExpiredAgentOrderUpdate = (
	order: AgentOrderRecord,
): AgentOrderUpdateInput => {
	assertAgentOrderTransition(
		order.status,
		{ type: "EXPIRE" },
		AgentOrderStatus.EXPIRED,
		"agent approval expiry",
	);
	return { status: AgentOrderStatus.EXPIRED };
};

export const getCheckoutCreatedAgentOrderUpdate = (
	order: AgentOrderRecord,
	input: {
		checkout_session_id: string;
		payment_intent_id: string;
		invoice_id?: string | null;
	},
): AgentOrderUpdateInput => {
	assertAgentOrderTransition(
		order.status,
		{ type: "CREATE_CHECKOUT" },
		AgentOrderStatus.CHECKOUT_CREATED,
		"agent checkout session creation",
	);

	return {
		status: AgentOrderStatus.CHECKOUT_CREATED,
		checkout_session_id: input.checkout_session_id,
		payment_intent_id: input.payment_intent_id,
		invoice_id: input.invoice_id ?? null,
	};
};

export const getCompletedAgentOrderUpdate = (
	order: AgentOrderRecord,
): AgentOrderUpdateInput => {
	assertAgentOrderTransition(
		order.status,
		{ type: "COMPLETE" },
		AgentOrderStatus.COMPLETED,
		"agent order completion",
	);

	return {
		status: AgentOrderStatus.COMPLETED,
	};
};

export const canCreateAgentCheckoutSession = (status: AgentOrderStatus) =>
	AGENT_ORDER_CREATE_CHECKOUT_SOURCES.includes(status);
