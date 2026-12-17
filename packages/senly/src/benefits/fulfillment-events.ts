import { BenefitFulfillmentStatus, EventsEnum } from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import {
	getCurrentDBAdapterAsyncLocalStorage,
	queueAfterTransactionHook,
	runWithTransaction,
} from "@/core/context/transaction";
import type { SenlyRuntimeEvents } from "@/core/runtime/events";
import type {
	BenefitFulfillmentResponse,
	BenefitGrantResponse,
} from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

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

export const MAX_FULFILLMENT_ATTEMPTS = 10;

export const FIRST_FAILURE_FULFILLMENT_STATUSES: BenefitFulfillmentStatus[] = [
	BenefitFulfillmentStatus.PENDING,
];

export const STALE_PENDING_FULFILLMENT_STATUSES: BenefitFulfillmentStatus[] = [
	BenefitFulfillmentStatus.PENDING,
];

export const RETRIABLE_FAILED_FULFILLMENT_STATUSES: BenefitFulfillmentStatus[] =
	[BenefitFulfillmentStatus.FAILED];

const EVENT_TYPE_BY_KIND = {
	delivered: EventsEnum.BENEFIT_FULFILLMENT_DELIVERED,
	failed: EventsEnum.BENEFIT_FULFILLMENT_FAILED,
	manual_revocation_required:
		EventsEnum.BENEFIT_GRANT_MANUAL_REVOCATION_REQUIRED,
} as const;

export type FulfillmentEventKind = keyof typeof EVENT_TYPE_BY_KIND;

export interface FulfillmentEventExtra {
	error?: { message: string };
	benefit_grant?: BenefitGrantResponse;
}

export const emitBenefitFulfillmentEvent = async (
	ctx: FulfillmentEventContext,
	fulfillment: BenefitFulfillmentResponse,
	kind: FulfillmentEventKind,
	extra?: FulfillmentEventExtra,
): Promise<void> => {
	const type = EVENT_TYPE_BY_KIND[kind];
	const data = { benefit_fulfillment: fulfillment, ...extra };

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
		// SAFETY: emitEvent only accesses runtimeEvents, appName, baseURL, tunnelURL, version, and requestId, all present on FulfillmentEventContext.
		emitEvent(ctx as PaymentContext, { type, data });
	});
};

class LostFulfillmentTransition extends Error {}

interface FulfillmentTransitionInput {
	expectedGrant?: Pick<BenefitGrantResponse, "id" | "status">;
	customerId: string;
	fulfillmentId: string;
	from: BenefitFulfillmentStatus[];
	patch: Parameters<
		InternalAdapter["updateBenefitFulfillmentStatusIfCurrent"]
	>[2];
	event?: { kind: FulfillmentEventKind; extra?: FulfillmentEventExtra };
}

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
			await emitCustomerStateChanged(ctx, input.customerId);
			if (input.expectedGrant) {
				const grant = await ctx.internalAdapter.findBenefitGrantById(
					input.expectedGrant.id,
				);
				if (grant?.status !== input.expectedGrant.status)
					throw new LostFulfillmentTransition();
			}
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
