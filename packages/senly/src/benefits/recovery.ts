import { CheckoutSessionStatus, SubscriptionStatus } from "@senly/shared";

import { readCheckoutEntitledBenefits } from "@/core/checkout/entitled-benefits";
import {
	queueAfterTransactionHook,
	runWithTransaction,
} from "@/core/context/transaction";
import { stripPrefix } from "@/core/db/utils";
import { ENTITLED_SUBSCRIPTION_STATUSES } from "@/core/subscriptions/lifecycle";
import type {
	InternalAdapter,
	PaymentContext,
	PluginHookDeliveryRecord,
} from "@/core/types/context";

import {
	grantBenefitsForPurchase,
	revokeBenefitsForScope,
	syncSeatBenefits,
} from "./grant-service";
import { syncSubscriptionBenefits } from "./plan-change";

type Action = "sync" | "grant" | "seats" | "revoke" | "final";

// The originating event and receipt commit together. The receipt owns the
// subscription ID even for item and seat events, whose object IDs differ.
export const recordBenefitWork = async (
	store: InternalAdapter,
	eventId: string,
	subscriptionId: string,
	action: Action,
) => {
	const [work] = await store.createPluginHookDeliveries(eventId, [
		{
			plugin_id: `!senly/benefits/${stripPrefix(subscriptionId)}/${action}`,
			hook: "subscription.benefits",
		},
	]);
	if (!work) throw new Error("Missing subscription benefit receipt");
	return work;
};

export const stagePurchaseWork = async (
	context: PaymentContext,
	eventId: string,
	paymentIntentId: string,
) => {
	const [work] = await context.internalAdapter.createPluginHookDeliveries(
		eventId,
		[
			{
				plugin_id: `!senly/benefits/${stripPrefix(paymentIntentId)}/purchase`,
				hook: "checkout.benefits",
			},
		],
	);
	if (!work) throw new Error("Missing checkout benefit receipt");
	await queueAfterTransactionHook(() => deliverBenefitWork(context, work));
};

export const deliverBenefitWork = async (
	context: PaymentContext,
	work: PluginHookDeliveryRecord,
) => {
	const store = context.internalAdapter;
	const [namespace, owner, id, action] = work.plugin_id.split("/");
	if (
		work.hook !==
			(action === "purchase" ? "checkout.benefits" : "subscription.benefits") ||
		owner !== "benefits" ||
		!id ||
		namespace !== "!senly"
	)
		throw new Error("Invalid subscription benefit receipt");
	try {
		await runWithTransaction(
			context.adapter,
			async () => {
				// The claim, internal entitlements and receipt deletion are a single
				// transaction. A stopped worker releases its claim on rollback.
				if (!(await store.claimPluginHookDelivery(work))) return;
				if (action === "purchase") {
					const checkout = await store.findCheckoutSessionByPaymentIntentId(id);
					if (checkout?.status !== CheckoutSessionStatus.COMPLETE)
						throw new Error("Missing completed checkout");
					const benefitIds = readCheckoutEntitledBenefits(
						await store.findCheckoutSessionInternalMetadata(
							stripPrefix(checkout.id),
						),
					);
					await grantBenefitsForPurchase(
						{ ...context, strictBenefitWrites: true },
						{
							customerId: checkout.customer_id,
							paymentIntentId: id,
							benefitIds,
						},
					);
					await store.completePluginHookDelivery(work.id);
					return;
				}
				await store.lockSubscription(id);
				const sub = await store.findSubscriptionById(id);
				if (!sub) throw new Error("Missing subscription for benefit delivery");
				const input = { subscriptionId: sub.id, customerId: sub.customer_id };
				const ctx = { ...context, strictBenefitWrites: true };
				const entitled = ENTITLED_SUBSCRIPTION_STATUSES.has(sub.status);
				switch (action) {
					case "seats":
						await syncSeatBenefits(ctx, sub.id);
						break;
					case "sync":
						if (entitled) await syncSubscriptionBenefits(ctx, input);
						break;
					case "grant":
						if (entitled)
							await grantBenefitsForPurchase(ctx, {
								...input,
								productIds: [
									...new Set(sub.items.map((item) => item.price.product_id)),
								],
							});
						break;
					case "revoke":
						if (!entitled) {
							const keep =
								sub.status === SubscriptionStatus.PAUSED ||
								(sub.status === SubscriptionStatus.CANCELED &&
									(await store.findSubscriptionRenewalDueAt(id)) !== null);
							await revokeBenefitsForScope(ctx, {
								...input,
								meterCredits: keep ? "keep" : undefined,
							});
						}
						break;
					case "final":
						if (sub.status === SubscriptionStatus.CANCELED)
							await revokeBenefitsForScope(ctx, {
								...input,
								meterCredits: "only",
							});
						break;
					default:
						throw new Error("Unknown subscription benefit action");
				}
				await store.completePluginHookDelivery(work.id);
			},
			{ requireTransaction: true },
		);
	} catch (error) {
		context.logger.error(
			error instanceof Error ? error : new Error(String(error)),
			{
				details: {
					operation: work.hook,
					eventId: work.event_id,
					objectId: id,
				},
			},
		);
	}
};

export const stageBenefitWork = async (
	context: PaymentContext,
	eventId: string,
	subscriptionId: string,
	action: Action,
) => {
	const work = await recordBenefitWork(
		context.internalAdapter,
		eventId,
		subscriptionId,
		action,
	);
	await queueAfterTransactionHook(() => deliverBenefitWork(context, work));
};
