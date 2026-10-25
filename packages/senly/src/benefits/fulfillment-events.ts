import type { BenefitFulfillmentStatus } from "@senly/shared";
import { EventsEnum } from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import {
	getCurrentDBAdapterAsyncLocalStorage,
	queueAfterTransactionHook,
	runWithTransaction,
} from "@/core/context/transaction";
import type { SenlyRuntimeEvents } from "@/core/runtime/events";
import type { BenefitFulfillmentResponse } from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

// A plain interface so both a PaymentContext and a plugin context fit.
export interface FulfillmentEventContext {
	adapter: DBAdapter;
	internalAdapter: InternalAdapter;
	runtimeEvents: SenlyRuntimeEvents;
	version: string;
	appName: string;
	baseURL?: string;
	tunnelURL?: string;
	requestId?: string;
}

/** Attempts at which the fulfillment sweep stops retrying a FAILED row. */
export const MAX_FULFILLMENT_ATTEMPTS = 10;

const EVENT_TYPE_BY_KIND = {
	delivered: EventsEnum.BENEFIT_FULFILLMENT_DELIVERED,
	failed: EventsEnum.BENEFIT_FULFILLMENT_FAILED,
} as const;

/** Writes the fulfillment event row; call it in the transaction that ran the CAS. The runtime event fires after commit. */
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

	await queueAfterTransactionHook(async () => {
		emitEvent(ctx as unknown as PaymentContext, { type, data });
	});
};

class LostFulfillmentTransition extends Error {}

interface FulfillmentTransitionInput {
	/** Prefixed id of the grant's customer. */
	customerId: string;
	fulfillmentId: string;
	from: BenefitFulfillmentStatus[];
	patch: Parameters<
		InternalAdapter["updateBenefitFulfillmentStatusIfCurrent"]
	>[2];
	event?: { kind: "delivered" | "failed"; extra?: Record<string, unknown> };
}

/**
 * Returns null, writing nothing, when another writer moved the fulfillment first.
 * Opens its own transaction, so it rejects a caller that is already inside one.
 */
export const recordFulfillmentTransition = async (
	ctx: FulfillmentEventContext,
	input: FulfillmentTransitionInput,
): Promise<BenefitFulfillmentResponse | null> => {
	const als = await getCurrentDBAdapterAsyncLocalStorage().catch(() => null);
	if (als?.getStore()?.inTransaction) {
		throw new Error(
			"recordFulfillmentTransition opens its own transaction; a lost CAS could not roll back an outer one.",
		);
	}

	try {
		return await runWithTransaction(ctx.adapter, async () => {
			// The state_version bump comes before the fulfillment row, matching the revoke path's lock order.
			await emitCustomerStateChanged(ctx, input.customerId);
			const updated =
				await ctx.internalAdapter.updateBenefitFulfillmentStatusIfCurrent(
					input.fulfillmentId,
					input.from,
					input.patch,
				);
			if (!updated) throw new LostFulfillmentTransition();
			if (input.event) {
				await emitBenefitFulfillmentEvent(
					ctx,
					updated,
					input.event.kind,
					input.event.extra,
				);
			}
			return updated;
		});
	} catch (error) {
		if (error instanceof LostFulfillmentTransition) return null;
		throw error;
	}
};
