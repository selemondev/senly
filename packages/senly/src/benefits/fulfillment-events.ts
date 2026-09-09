import { EventsEnum } from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import type { SenlyRuntimeEvents } from "@/core/runtime/events";
import type { BenefitFulfillmentResponse } from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";

// Minimal context both emitters need. Kept structural so it accepts BOTH a
// full PaymentContext (the sweep in worker.ts) and a plugin context
// (Discord/GitHub/Slack delivery jobs), which carry the same identity fields
// but not the rest of PaymentContext. `internalAdapter.createEvent` persists
// the durable event record (webhook fan-out reads this table); `emitEvent`
// publishes it on the in-process runtime bus.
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

// Emit a benefit-fulfillment lifecycle event. Mirrors the BENEFIT_GRANT_FAILED
// emission in grant-service.ts: persist a durable event row (makes the event
// webhook-eligible via getKnownEventTypes, which walks EventsEnum) AND publish
// it on the runtime bus. Called by the delivery plugins on their terminal
// transition and by the pending-fulfillment sweep when it force-fails a stuck
// row. Best-effort at the call site: emitting must never undo the CAS that
// already recorded the delivery outcome.
export const emitBenefitFulfillmentEvent = async (
	ctx: FulfillmentEventContext,
	fulfillment: BenefitFulfillmentResponse,
	kind: "delivered" | "failed",
	extra?: Record<string, unknown>,
): Promise<void> => {
	const type = EVENT_TYPE_BY_KIND[kind];
	const data = { benefit_fulfillment: fulfillment, ...extra };

	// Include the row's `updated_at` in the idempotency key so DISTINCT transitions
	// each emit, while a duplicate emit of the SAME transition (e.g. a job retry
	// after the CAS already won) is still deduped. Keying on the id alone would
	// suppress a legitimate re-delivery event after revoke+regrant (same id, new
	// transition). Falls back to created_at if updated_at is absent.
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
