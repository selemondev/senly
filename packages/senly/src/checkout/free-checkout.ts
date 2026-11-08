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
import {
	claimCheckoutDiscount,
	recordCheckoutDiscountRedemption,
} from "@/core/checkout/session-discount";
import {
	type CheckoutSubscriptionStart,
	runCheckoutSubscriptionEffects,
	startCheckoutSubscription,
} from "@/core/checkout/subscription-checkout";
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
	input: { phoneNumber: string; discountAmount: number },
): Promise<CheckoutSessionResponse | null> => {
	const { internalAdapter, adapter } = ctx.context;
	const requestId = ctx.context.requestId ?? `checkout:${session.id}`;
	let subscriptionStart: CheckoutSubscriptionStart | null = null;

	const { result: completed, event } = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			requireTransaction: true,
			execute: async () => {
				if (session.discount_id && input.discountAmount > 0) {
					await internalAdapter.lockCustomer(stripPrefix(session.customer_id));
					const claimed = await claimCheckoutDiscount(adapter, {
						discount_id: session.discount_id,
						customer_id: session.customer_id,
					});
					if (!claimed) {
						throw new ApiError(
							"The promotion code on this checkout session reached its redemption limit or is no longer valid.",
							"DISCOUNT_NOT_APPLICABLE",
							422,
							{ reason: "DISCOUNT_MAX_USES_REACHED" },
						);
					}
				}
				const done = await internalAdapter.completeOpenCheckoutSession(
					stripPrefix(session.id),
					nowUnix(),
				);
				if (!done) return null;
				if (done.mode === CheckoutSessionMode.SUBSCRIPTION) {
					subscriptionStart = await startCheckoutSubscription(
						adapter,
						internalAdapter,
						done,
						{
							phoneNumber: input.phoneNumber,
							paymentIntent: null,
							writer: {
								apiVersion: ctx.context.version,
								requestId,
								actor: AuditActor.API,
							},
						},
					);
					return (
						(await internalAdapter.findCheckoutSessionById(
							stripPrefix(done.id),
						)) ?? done
					);
				}
				if (done.discount_id && input.discountAmount > 0) {
					await recordCheckoutDiscountRedemption(adapter, {
						discount_id: done.discount_id,
						customer_id: done.customer_id,
						subscription_id: null,
						discount_amount: input.discountAmount,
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

	const start: CheckoutSubscriptionStart | null = subscriptionStart;
	if (start) {
		await runCheckoutSubscriptionEffects(ctx.context, start, null);
	} else {
		const snapshot = completed.metadata?._senly_benefit_ids;
		if (
			Array.isArray(snapshot) &&
			snapshot.every((benefitId) => typeof benefitId === "string")
		) {
			await grantBenefitsForPurchase(ctx.context, {
				customerId: completed.customer_id,
				benefitIds: snapshot,
			});
		}
	}
	return completed;
};
