import {
	AgentOrderStatus,
	AuditAction,
	AuditActor,
	CheckoutSessionMode,
	CheckoutSessionStatus,
	EventsEnum,
} from "@senly/shared";
import * as z from "zod";

import {
	AGENT_ORDER_COMPLETE_SOURCES,
	getCompletedAgentOrderUpdate,
} from "@/core/agents/order-state-machine";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { stageBenefitWork, stagePurchaseWork } from "@/core/benefits/recovery";
import { readTrackedDiscountRedemptionIds } from "@/core/checkout/alternate-currencies";
import { readCheckoutChargeSnapshot } from "@/core/checkout/charge-snapshot";
import { readCheckoutEntitledBenefits } from "@/core/checkout/entitled-benefits";
import { findProductIdsForLineItems } from "@/core/checkout/line-item-products";
import {
	claimCheckoutDiscount,
	recordCheckoutDiscountRedemption,
} from "@/core/checkout/session-discount";
import { grantCheckoutSubscriptionBenefits } from "@/core/checkout/subscription-checkout";
import { queueAfterTransactionHook } from "@/core/context";
import { stripPrefix } from "@/core/db/utils";
import {
	type LateCheckoutOptions,
	refundPaymentForExpiredCheckoutSession,
	refundPaymentForSupersededCheckoutSession,
} from "@/core/invoices/settle-invoice";
import type {
	CheckoutSessionResponse,
	EventResponse,
	PaymentIntentResponse,
} from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import { getCurrentUnixTimestamp } from "@/core/utils/time";

type ApiEventSource = {
	id: string;
	type: string;
	object_type: string | null;
	object_id: string | null;
	api_version: string | null;
};

const apiEventMeta = (event: ApiEventSource | null | undefined) =>
	event
		? {
				id: event.id,
				type: event.type,
				objectType: event.object_type ?? null,
				objectId: event.object_id ?? null,
				apiVersion: event.api_version ?? null,
			}
		: null;

const completeAgentOrder = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	checkoutSession: CheckoutSessionResponse,
	options: LateCheckoutOptions,
	scope: string,
) => {
	const agentOrder = await internalAdapter.findAgentOrderByCheckoutSessionId(
		stripPrefix(checkoutSession.id),
	);
	if (!agentOrder || agentOrder.status === AgentOrderStatus.COMPLETED) return;
	const completedOrderChange = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			execute: () =>
				internalAdapter.updateAgentOrderIfStatus(
					stripPrefix(agentOrder.id),
					AGENT_ORDER_COMPLETE_SOURCES,
					getCompletedAgentOrderUpdate(agentOrder),
				),
			event: (order) =>
				order
					? {
							type: EventsEnum.AGENT_ORDER_UPDATED,
							data: {
								agent_order: order,
								previous_attributes: { status: agentOrder.status },
							},
							object_type: "agent_order",
							object_id: stripPrefix(agentOrder.id),
							api_version: options.apiVersion,
							request_id: options.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.AGENT_ORDER_UPDATED,
								`${stripPrefix(agentOrder.id)}:completed`,
							),
						}
					: null,
			afterEvent: async ({ result }) => {
				if (!result) return;
				await internalAdapter.createAuditLog({
					action: AuditAction.UPDATE,
					actor_type: AuditActor.SYSTEM,
					object_type: "agent_order",
					object_id: agentOrder.id,
					changes: { before: agentOrder, after: result },
					api_version: options.apiVersion,
					metadata: { request_id: options.requestId },
				});
			},
		},
	);
	const completedOrder = completedOrderChange.result;
	if (!completedOrder) return;
	await queueAfterTransactionHook(() =>
		runPostCommitEffects(
			{ context },
			{
				event: completedOrderChange.event,
				scope,
				task: async () => {
					emitEvent(context, {
						type: "agent_order.updated",
						data: buildEventData({
							domain: "agent_order",
							action: "updated",
							resource: completedOrder,
							apiEvent: apiEventMeta(completedOrderChange.event),
						}),
					});
				},
			},
		),
	);
};

export const settleCheckoutForPaidIntent = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	paymentIntent: Pick<PaymentIntentResponse, "id" | "metadata">,
	options: LateCheckoutOptions,
) => {
	const checkoutSession =
		await internalAdapter.findCheckoutSessionByPaymentIntentId(
			stripPrefix(paymentIntent.id),
		);
	if (
		!checkoutSession ||
		!checkoutSession.payment_intent_id ||
		stripPrefix(checkoutSession.payment_intent_id) !==
			stripPrefix(paymentIntent.id)
	) {
		await refundPaymentForSupersededCheckoutSession(
			context,
			internalAdapter,
			adapter,
			paymentIntent,
			options,
			checkoutSession ?? undefined,
		);
		return;
	}

	let completedCheckoutSession =
		checkoutSession.status === CheckoutSessionStatus.COMPLETE
			? checkoutSession
			: null;
	if (checkoutSession.status === CheckoutSessionStatus.COMPLETE) {
		await completeAgentOrder(
			context,
			internalAdapter,
			adapter,
			checkoutSession,
			options,
			"agent.order.complete.repair",
		);
	} else {
		const completedAt = getCurrentUnixTimestamp();
		let discountRefusedEvent: EventResponse | null = null;
		const checkoutSessionCompleted = await atomicStateChange(
			adapter,
			internalAdapter,
			{
				execute: async () => {
					const internalMetadata =
						await internalAdapter.findCheckoutSessionInternalMetadata(
							stripPrefix(checkoutSession.id),
						);
					const chargeSnapshot = readCheckoutChargeSnapshot(
						internalMetadata,
						paymentIntent.id,
					);
					const ownedRedemptionIds =
						readTrackedDiscountRedemptionIds(internalMetadata);
					const chargedDiscounts =
						checkoutSession.mode === CheckoutSessionMode.PAYMENT
							? (chargeSnapshot?.discounts ?? [])
							: [];
					if (chargedDiscounts.length > 0) {
						await internalAdapter.lockCustomer(
							stripPrefix(checkoutSession.customer_id),
						);
						let claimed = true;
						for (const entry of [...chargedDiscounts].sort((a, b) =>
							stripPrefix(a.discount_id).localeCompare(
								stripPrefix(b.discount_id),
							),
						)) {
							claimed = await claimCheckoutDiscount(adapter, {
								discount_id: entry.discount_id,
								customer_id: checkoutSession.customer_id,
								discount_code_id: entry.discount_code_id,
								owned_redemption_ids: ownedRedemptionIds,
							});
							if (!claimed) break;
						}
						if (!claimed) {
							const expired = await internalAdapter.expireCheckoutSession(
								stripPrefix(checkoutSession.id),
							);
							if (expired) {
								discountRefusedEvent = await internalAdapter.createEvent({
									type: EventsEnum.CHECKOUT_SESSION_EXPIRED,
									data: { checkout_session: expired },
									object_type: "checkout_session",
									object_id: stripPrefix(expired.id),
									api_version: options.apiVersion,
									request_id: options.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.CHECKOUT_SESSION_EXPIRED,
										stripPrefix(expired.id),
									),
								});
							}
							return null;
						}
					}

					const completed = await internalAdapter.completeOpenCheckoutSession(
						stripPrefix(checkoutSession.id),
						completedAt,
						undefined,
						checkoutSession.currency,
						paymentIntent.id,
					);
					if (completed) {
						for (const entry of chargedDiscounts) {
							await recordCheckoutDiscountRedemption(adapter, {
								checkout_session_id: completed.id,
								discount_id: entry.discount_id,
								customer_id: completed.customer_id,
								subscription_id: null,
								discount_amount: entry.amount,
								discount_code_id: entry.discount_code_id,
							});
						}
						if (completed.mode === CheckoutSessionMode.PAYMENT) {
							const entitled = await internalAdapter.findBenefitsForProducts(
								await findProductIdsForLineItems(
									internalAdapter,
									completed.line_items,
								),
							);
							await internalAdapter.recordCheckoutEntitledBenefits(
								stripPrefix(completed.id),
								entitled.map((benefit) => benefit.id),
							);
						}
					}
					return completed;
				},
				event: (session) =>
					session
						? {
								type: EventsEnum.CHECKOUT_SESSION_COMPLETED,
								data: { checkout_session: session },
								object_type: "checkout_session",
								object_id: stripPrefix(checkoutSession.id),
								api_version: options.apiVersion,
								request_id: options.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.CHECKOUT_SESSION_COMPLETED,
									stripPrefix(checkoutSession.id),
								),
							}
						: null,
				afterEvent: async ({ result: completedSession, event }) => {
					if (!completedSession) return;
					if (
						completedSession.mode === CheckoutSessionMode.SUBSCRIPTION &&
						completedSession.subscription_id
					) {
						await stageBenefitWork(
							context,
							event.id,
							completedSession.subscription_id,
							"grant",
						);
					}
					if (completedSession.mode === CheckoutSessionMode.PAYMENT) {
						const benefitIds = readCheckoutEntitledBenefits(
							await internalAdapter.findCheckoutSessionInternalMetadata(
								stripPrefix(completedSession.id),
							),
						);
						if (benefitIds.length)
							await stagePurchaseWork(context, event.id, paymentIntent.id);
					}
					await internalAdapter.createAuditLog({
						action: AuditAction.UPDATE,
						actor_type: AuditActor.SYSTEM,
						object_type: "checkout_session",
						object_id: checkoutSession.id,
						changes: { before: checkoutSession, after: completedSession },
						api_version: options.apiVersion,
						metadata: { request_id: options.requestId },
					});
					return completeAgentOrder(
						context,
						internalAdapter,
						adapter,
						checkoutSession,
						options,
						"agent.order.complete",
					);
				},
			},
		);

		const completedSession = checkoutSessionCompleted.result;
		if (discountRefusedEvent) {
			await queueAfterTransactionHook(() =>
				runPostCommitEffects(
					{ context },
					{ event: discountRefusedEvent, scope: "checkout_session.expired" },
				),
			);
		}

		if (!completedSession) {
			const currentSession = await internalAdapter.findCheckoutSessionById(
				stripPrefix(checkoutSession.id),
			);
			const superseded =
				!currentSession ||
				currentSession.payment_intent_id === null ||
				stripPrefix(currentSession.payment_intent_id) !==
					stripPrefix(paymentIntent.id);
			completedCheckoutSession =
				!superseded && currentSession.status === CheckoutSessionStatus.COMPLETE
					? currentSession
					: null;
			context.logger.warn(
				"Payment succeeded for a checkout session that is no longer OPEN; skipping session completion side effects",
				{
					checkout_session_id: checkoutSession.id,
					payment_intent_id: paymentIntent.id,
					request_id: options.requestId,
				},
			);
			if (superseded) {
				await refundPaymentForSupersededCheckoutSession(
					context,
					internalAdapter,
					adapter,
					paymentIntent,
					options,
					currentSession ?? checkoutSession,
				);
			} else if (
				currentSession.status === CheckoutSessionStatus.EXPIRED &&
				currentSession.mode !== CheckoutSessionMode.SUBSCRIPTION
			) {
				await refundPaymentForExpiredCheckoutSession(
					context,
					internalAdapter,
					adapter,
					currentSession,
					options,
				);
			}
		} else {
			// New completions commit benefit work with the event. Only replays need repair.
			completedCheckoutSession = null;
			await queueAfterTransactionHook(() =>
				runPostCommitEffects(
					{ context },
					{
						event: checkoutSessionCompleted.event,
						scope: "checkout_session.completed",
						task: async () => {
							emitEvent(context, {
								type: "checkout_session.completed",
								data: buildEventData({
									domain: "checkout_session",
									action: "completed",
									resource: completedSession,
									apiEvent: apiEventMeta(checkoutSessionCompleted.event),
								}),
							});
						},
					},
				),
			);
		}
	}
	if (completedCheckoutSession?.mode === CheckoutSessionMode.SUBSCRIPTION) {
		await grantCheckoutSubscriptionBenefits(
			context,
			completedCheckoutSession.subscription_id,
		);
	}
	if (completedCheckoutSession?.mode === CheckoutSessionMode.PAYMENT) {
		const entitledBenefitIds = readCheckoutEntitledBenefits(
			await internalAdapter.findCheckoutSessionInternalMetadata(
				stripPrefix(completedCheckoutSession.id),
			),
		);
		if (entitledBenefitIds.length > 0) {
			await grantBenefitsForPurchase(context, {
				customerId: completedCheckoutSession.customer_id,
				benefitIds: entitledBenefitIds,
				paymentIntentId: paymentIntent.id,
			});
		}
	}
};

const checkoutIntentMetadataSchema = z
	.looseObject({ checkout_session_id: z.string().min(1).optional() })
	.catch({});

export const settleCheckoutForCheckoutIntent = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	paymentIntent: Pick<PaymentIntentResponse, "id" | "metadata">,
	options: LateCheckoutOptions,
) => {
	if (
		!checkoutIntentMetadataSchema.parse(paymentIntent.metadata ?? {})
			.checkout_session_id
	) {
		return;
	}
	await settleCheckoutForPaidIntent(
		context,
		internalAdapter,
		adapter,
		paymentIntent,
		options,
	);
};
