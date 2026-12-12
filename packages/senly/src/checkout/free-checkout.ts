import { ApiError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	CheckoutSessionMode,
	EventsEnum,
	PaymentIntentStatus,
} from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { readTrackedDiscountRedemptionIds } from "@/core/checkout/alternate-currencies";
import { withoutCheckoutChargeSnapshot } from "@/core/checkout/charge-snapshot";
import { findProductIdsForLineItems } from "@/core/checkout/line-item-products";
import {
	type AppliedCheckoutDiscount,
	claimCheckoutDiscount,
	recordCheckoutDiscountRedemption,
} from "@/core/checkout/session-discount";
import { withSupersededPaymentIntent } from "@/core/checkout/superseded-payment-intents";
import { nowUnix } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import {
	type CanceledInvoicePaymentIntent,
	cancelUnsentPaymentIntentInTransaction,
	runCanceledInvoicePaymentIntentEffects,
} from "@/core/invoices/void-invoice";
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
	let canceledIntent: CanceledInvoicePaymentIntent | null = null;

	const { result: completed, event } = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			requireTransaction: true,
			execute: async () => {
				const internalMetadata =
					await internalAdapter.findCheckoutSessionInternalMetadata(
						stripPrefix(session.id),
					);
				const ownedRedemptionIds =
					readTrackedDiscountRedemptionIds(internalMetadata);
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
							owned_redemption_ids: ownedRedemptionIds,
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
					session.currency,
				);
				if (!done) return null;
				if (done.payment_intent_id) {
					const existingIntent = await internalAdapter.findPaymentIntentById(
						done.payment_intent_id,
					);
					const existingAttempts = existingIntent
						? await internalAdapter.lockPaymentAttemptsForIntent(
								existingIntent.id,
							)
						: [];
					if (
						existingIntent?.status ===
							PaymentIntentStatus.REQUIRES_CONFIRMATION &&
						existingAttempts.length === 0
					) {
						canceledIntent = await cancelUnsentPaymentIntentInTransaction(
							{ adapter, internalAdapter },
							existingIntent,
							{
								apiVersion: ctx.context.version,
								requestId,
								audit: {
									actor_type: AuditActor.API,
									metadata: { request_id: requestId },
								},
							},
							"payment_superseded",
						);
						if (canceledIntent) {
							await getAdapterOperations(adapter).update(
								"checkout_sessions",
								[{ field: "id", value: stripPrefix(done.id) }],
								{
									payment_intent_id: null,
									internal_metadata: withoutCheckoutChargeSnapshot(
										withSupersededPaymentIntent(
											internalMetadata,
											existingIntent.id,
										),
									),
								},
							);
						}
					}
				}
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
				return canceledIntent
					? ((await internalAdapter.findCheckoutSessionById(done.id)) ?? done)
					: done;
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
				if (done.mode === CheckoutSessionMode.PAYMENT) {
					await grantBenefitsForPurchase(
						{ ...ctx.context, strictBenefitWrites: true },
						{
							customerId: done.customer_id,
							productIds: await findProductIdsForLineItems(
								internalAdapter,
								done.line_items,
							),
						},
					);
				}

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

	if (canceledIntent) {
		await runCanceledInvoicePaymentIntentEffects(
			ctx.context,
			[canceledIntent],
			"payment_superseded",
		);
	}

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

	return completed;
};
