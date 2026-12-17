import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { stripPrefix } from "@/core/db/utils";
import type { AgentOrderRecord, PaymentContext } from "@/core/types/context";

import {
	AGENT_ORDER_EXPIRE_SOURCES,
	getExpiredAgentOrderUpdate,
} from "./order-state-machine";

type AgentOrderExpiryContext = PaymentContext & { requestId?: string };

export const expireAgentOrder = async (
	context: AgentOrderExpiryContext,
	order: AgentOrderRecord,
	audit: {
		actor_type: AuditActor;
		ip_address?: string;
		user_agent?: string;
	},
) => {
	const { result, event } = await atomicStateChange(
		context.adapter,
		context.internalAdapter,
		{
			execute: () =>
				context.internalAdapter.updateAgentOrderIfStatus(
					stripPrefix(order.id),
					AGENT_ORDER_EXPIRE_SOURCES,
					getExpiredAgentOrderUpdate(order),
				),
			event: (expiredOrder) =>
				expiredOrder
					? {
							type: EventsEnum.AGENT_ORDER_UPDATED,
							data: {
								agent_order: expiredOrder,
								previous_attributes: { status: order.status },
							},
							object_type: "agent_order",
							object_id: stripPrefix(order.id),
							api_version: context.version,
							request_id: context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.AGENT_ORDER_UPDATED,
								`${stripPrefix(order.id)}:approval-expired`,
							),
						}
					: null,
			afterEvent: async ({ result: expiredOrder, event }) => {
				if (!expiredOrder) return;
				await context.internalAdapter.createAuditLog({
					action: AuditAction.UPDATE,
					actor_type: audit.actor_type,
					object_type: "agent_order",
					object_id: expiredOrder.id,
					changes: { before: order, after: expiredOrder },
					api_version: event.api_version ?? undefined,
					ip_address: audit.ip_address,
					user_agent: audit.user_agent,
					metadata: context.requestId ? { request_id: context.requestId } : {},
				});
			},
		},
	);

	if (result) {
		await runPostCommitEffects(
			{ context },
			{
				event,
				scope: "agent.order.approval_expire",
				task: async () => {
					emitEvent(context, {
						type: "agent_order.updated",
						data: buildEventData({
							domain: "agent_order",
							action: "updated",
							resource: result,
							apiEvent: event
								? {
										id: event.id,
										type: event.type,
										objectType: event.object_type ?? null,
										objectId: event.object_id ?? null,
										apiVersion: event.api_version ?? null,
									}
								: null,
						}),
					});
				},
			},
		);
	}

	return result;
};

export const sweepExpiredAgentOrders = async (
	context: AgentOrderExpiryContext,
	now: Date,
	limit: number,
) => {
	const due = await context.internalAdapter.findAgentOrdersPastApprovalDeadline(
		now,
		limit,
		AGENT_ORDER_EXPIRE_SOURCES,
	);
	let expired = 0;
	for (const order of due) {
		const result = await expireAgentOrder(context, order, {
			actor_type: AuditActor.SYSTEM,
		});
		if (result) expired += 1;
	}
	return { due: due.length, expired };
};
