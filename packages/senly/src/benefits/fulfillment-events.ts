import { EventsEnum } from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import type { SenlyRuntimeEvents } from "@/core/runtime/events";
import type { BenefitFulfillmentResponse } from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";

// A plain interface so both a PaymentContext and a plugin context fit.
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

// Callers treat this as best effort: emitting must never undo the CAS that recorded the outcome.
export const emitBenefitFulfillmentEvent = async (
	ctx: FulfillmentEventContext,
	fulfillment: BenefitFulfillmentResponse,
	kind: "delivered" | "failed",
	extra?: Record<string, unknown>,
): Promise<void> => {
	const type = EVENT_TYPE_BY_KIND[kind];
	const data = { benefit_fulfillment: fulfillment, ...extra };

	// Keyed on `updated_at` so each transition emits once, even after revoke and regrant.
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
