import { ApiError } from "@senly/errors";
import { AgentOrderStatus } from "@senly/shared";

import type { AgentOrderRecord } from "../types/context";

// Agent orders move through a small, explicit lifecycle. Senly centralizes
// legal transitions here so API routes and async workers cannot drift apart.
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

const AGENT_ORDER_TRANSITIONS: Record<
	AgentOrderStatus,
	readonly AgentOrderStatus[]
> = {
	[AgentOrderStatus.REQUIRES_APPROVAL]: [
		AgentOrderStatus.APPROVED,
		AgentOrderStatus.CANCELED,
		AgentOrderStatus.EXPIRED,
		AgentOrderStatus.REJECTED,
	],
	[AgentOrderStatus.APPROVED]: [
		AgentOrderStatus.CHECKOUT_CREATED,
		AgentOrderStatus.CANCELED,
		AgentOrderStatus.EXPIRED,
		AgentOrderStatus.REJECTED,
	],
	[AgentOrderStatus.CHECKOUT_CREATED]: [
		AgentOrderStatus.COMPLETED,
		AgentOrderStatus.CANCELED,
		AgentOrderStatus.EXPIRED,
	],
	[AgentOrderStatus.COMPLETED]: [],
	[AgentOrderStatus.REJECTED]: [],
	[AgentOrderStatus.CANCELED]: [],
	[AgentOrderStatus.EXPIRED]: [],
};

const assertAgentOrderTransition = (
	currentStatus: AgentOrderStatus,
	nextStatus: AgentOrderStatus,
	context: string,
) => {
	if (currentStatus === nextStatus) {
		return;
	}

	if (!AGENT_ORDER_TRANSITIONS[currentStatus].includes(nextStatus)) {
		throw new ApiError(
			`Agent order cannot transition from ${currentStatus} to ${nextStatus} during ${context}`,
			"AGENT_ORDER_INVALID_STATE_TRANSITION",
			409,
		);
	}
};

export const getInitialAgentOrderState = (): {
	status: AgentOrderStatus.REQUIRES_APPROVAL;
} => ({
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
			AgentOrderStatus.REQUIRES_APPROVAL,
			"agent order approval",
		);
		return { approval_count: input.approval_count };
	}

	assertAgentOrderTransition(
		order.status,
		AgentOrderStatus.APPROVED,
		"agent order approval",
	);
	return {
		status: AgentOrderStatus.APPROVED,
		approval_count: input.approval_count,
		approved_at: input.approved_at ?? Math.floor(Date.now() / 1000),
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
		AgentOrderStatus.REJECTED,
		"agent order rejection",
	);
	return {
		status: AgentOrderStatus.REJECTED,
		rejected_at: input.rejected_at ?? Math.floor(Date.now() / 1000),
		rejected_by_type: "human",
		rejected_by_id: input.rejected_by_id,
		rejection_reason: input.reason,
	};
};

export const getExpiredAgentOrderUpdate = (
	order: AgentOrderRecord,
): AgentOrderUpdateInput => {
	assertAgentOrderTransition(
		order.status,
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
	},
): AgentOrderUpdateInput => {
	assertAgentOrderTransition(
		order.status,
		AgentOrderStatus.CHECKOUT_CREATED,
		"agent checkout session creation",
	);

	return {
		status: AgentOrderStatus.CHECKOUT_CREATED,
		checkout_session_id: input.checkout_session_id,
		payment_intent_id: input.payment_intent_id,
	};
};

export const getCompletedAgentOrderUpdate = (
	order: AgentOrderRecord,
): AgentOrderUpdateInput => {
	assertAgentOrderTransition(
		order.status,
		AgentOrderStatus.COMPLETED,
		"agent order completion",
	);

	return {
		status: AgentOrderStatus.COMPLETED,
	};
};

export const canCreateAgentCheckoutSession = (status: AgentOrderStatus) =>
	[AgentOrderStatus.APPROVED, AgentOrderStatus.CHECKOUT_CREATED].includes(
		status,
	);
