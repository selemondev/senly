import { EventsEnum } from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import type { SenlyRuntimeEvents } from "@/core/runtime/events";
import type { BenefitFulfillmentResponse } from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";

// Structural so it accepts both a full PaymentContext and a plugin context, which
// carry the same identity fields.
export interface FulfillmentEventContext {
	internalAdapter: InternalAdapter;
	runtimeEvents: SenlyRuntimeEvents;
	version: string;
	appName: string;
	baseURL?: string;
	tunnelURL?: string;
	requestId?: string;
}

const EVENT_TYPE_BY_KIND = {
	delivered: EventsEnum.BENEFIT_FULFILLMENT_DELIVERED,
	failed: EventsEnum.BENEFIT_FULFILLMENT_FAILED,
} as const;

// Persist a durable, webhook-eligible event row AND publish it on the runtime bus.
// Best-effort at the call site: emitting must never undo the CAS that recorded
// the delivery outcome.
export const emitBenefitFulfillmentEvent = async (
	ctx: FulfillmentEventContext,
	fulfillment: BenefitFulfillmentResponse,
	kind: "delivered" | "failed",
	extra?: Record<string, unknown>,
): Promise<void> => {
	const type = EVENT_TYPE_BY_KIND[kind];
	const data = { benefit_fulfillment: fulfillment, ...extra };

	// Key on `updated_at` so distinct transitions (e.g. after revoke+regrant) each
	// emit while a duplicate emit of the same transition is deduped.
	const transitionMarker = fulfillment.updated_at ?? fulfillment.created_at;
	await ctx.internalAdapter.createEvent({
		type,
		data,
		object_type: "benefit_fulfillment",
		object_id: fulfillment.id,
		api_version: ctx.version,
		request_id: ctx.requestId,
		idempotency_key: generateEventIdempotencyKey(
			type,
			`${fulfillment.id}:${transitionMarker}`,
		),
	});

	emitEvent(ctx as unknown as PaymentContext, { type, data });
};
