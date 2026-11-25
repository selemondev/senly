import { ApiError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	CheckoutSessionMode,
	EventsEnum,
} from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { findProductIdsForLineItems } from "@/core/checkout/line-item-products";
import {
	type AppliedCheckoutDiscount,
	claimCheckoutDiscount,
	recordCheckoutDiscountRedemption,
} from "@/core/checkout/session-discount";
import { nowUnix } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import type { CheckoutSessionResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";

export const completeCheckoutWithoutPayment = async (
	ctx: {
		context: PaymentContext & { requestId?: string };
		request?: Request;
	},
	session: CheckoutSessionResponse,
	input: { discounts: readonly AppliedCheckoutDiscount[] },
): Promise<CheckoutSessionResponse | null> => {
	const { internalAdapter, adapter } = ctx.context;
	const requestId = ctx.context.requestId ?? `checkout:${session.id}`;

	const { result: completed, event } = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			requireTransaction: true,
			execute: async () => {
				if (input.discounts.length > 0) {
					await internalAdapter.lockCustomer(stripPrefix(session.customer_id));
					for (const entry of [...input.discounts].sort((a, b) =>
						stripPrefix(a.discount_id).localeCompare(
							stripPrefix(b.discount_id),
						),
					)) {
						const claimed = await claimCheckoutDiscount(adapter, {
							discount_id: entry.discount_id,
							customer_id: session.customer_id,
							discount_code_id: entry.discount_code_id,
						});
						if (!claimed) {
							throw new ApiError(
								"A promotion code on this checkout session reached its redemption limit or is no longer valid.",
								"DISCOUNT_NOT_APPLICABLE",
								422,
								{ reason: "DISCOUNT_MAX_USES_REACHED" },
							);
						}
					}
				}
				const done = await internalAdapter.completeOpenCheckoutSession(
					stripPrefix(session.id),
					nowUnix(),
					session.discounts.map((entry) => entry.discount_id),
				);
				if (!done) return null;
				for (const entry of input.discounts) {
					await recordCheckoutDiscountRedemption(adapter, {
						checkout_session_id: done.id,
						discount_id: entry.discount_id,
						customer_id: done.customer_id,
						subscription_id: null,
						discount_amount: entry.amount,
						discount_code_id: entry.discount_code_id,
					});
				}
				return done;
			},
			event: (done) =>
				done
					? {
							type: EventsEnum.CHECKOUT_SESSION_COMPLETED,
							data: { checkout_session: done },
							object_type: "checkout_session",
							object_id: stripPrefix(done.id),
							api_version: ctx.context.version,
							request_id: requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.CHECKOUT_SESSION_COMPLETED,
								stripPrefix(done.id),
							),
						}
					: null,
			afterEvent: async ({ result: done, event }) => {
				if (!done || !event) return;
				await internalAdapter.createAuditLog({
					action: AuditAction.UPDATE,
					actor_type: AuditActor.API,
					object_type: "checkout_session",
					object_id: done.id,
					changes: {
						before: { status: session.status },
						after: { status: done.status, completed_at: done.completed_at },
					},
					api_version: event.api_version,
					metadata: { request_id: requestId },
				});
			},
		},
	);
	if (!completed) return null;

	await runPostCommitEffects(ctx, {
		event,
		scope: "checkout.session.complete_free",
		task: async () => {
			emitEvent(ctx.context, {
				type: "checkout_session.completed",
				data: buildEventData({
					domain: "checkout_session",
					action: "completed",
					resource: completed,
					apiEvent: event ? getApiEventMeta(event) : null,
				}),
			});
		},
	});

	if (completed.mode === CheckoutSessionMode.PAYMENT) {
		await grantBenefitsForPurchase(ctx.context, {
			customerId: completed.customer_id,
			productIds: await findProductIdsForLineItems(
				internalAdapter,
				completed.line_items,
			),
		});
	}
	return completed;
};
