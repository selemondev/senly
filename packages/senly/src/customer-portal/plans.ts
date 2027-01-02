import { ApiError } from "@senly/errors";

import { saleAvailability } from "@/core/prices/availability";
import type {
	CustomerPortalPlanChangeRequest,
	CustomerPortalSubscription,
	SubscriptionResponse,
} from "@/core/schemas";

import type { PortalRouteContext } from "./session";

export type PortalPlanAuthority = {
	actor: { customerId: string; sessionId: string };
	verify: (subscription: SubscriptionResponse | null) => Promise<void>;
};
type PlanOption = NonNullable<
	CustomerPortalSubscription["plan_changes"]
>[number];
type PlanChoices = Pick<
	CustomerPortalSubscription,
	"plan_changes" | "scheduled_plan"
>;
const eligibleModel = (model: string) =>
	model === "FLAT" || model === "PER_UNIT";

export function portalUnitAmount(
	price: Pick<
		SubscriptionResponse["items"][number]["price"],
		"currency" | "currency_options" | "unit_amount"
	>,
	currency: SubscriptionResponse["currency"],
) {
	return price.currency === currency
		? price.unit_amount
		: (price.currency_options[currency]?.unit_amount ?? null);
}

export async function portalPlans(
	ctx: PortalRouteContext,
	subscription: SubscriptionResponse,
): Promise<PlanChoices> {
	const rules = ctx.context.options.customerPortal?.planChanges;
	const [item] = subscription.items;
	if (
		!rules?.length ||
		!item ||
		!Number.isSafeInteger(item.quantity) ||
		item.quantity < 1 ||
		subscription.items.length !== 1 ||
		subscription.cancel_at_period_end ||
		subscription.cancel_at != null ||
		(subscription.status !== "ACTIVE" && subscription.status !== "TRIALING") ||
		item.price.type !== "RECURRING" ||
		!eligibleModel(item.price.pricing_model)
	)
		return {};
	const current = portalUnitAmount(item.price, subscription.currency);
	if (current === null) return {};
	const targets = new Map<string, "now" | "period_end">();
	for (const rule of rules) {
		if (rule.fromPriceId !== item.price.id || rule.toPriceId === item.price.id)
			continue;
		if (rule.applyAt !== "now" && rule.applyAt !== "period_end") continue;
		if (
			targets.has(rule.toPriceId) &&
			targets.get(rule.toPriceId) !== rule.applyAt
		)
			return {};
		targets.set(rule.toPriceId, rule.applyAt);
	}
	if (!targets.size) return {};
	const store = ctx.context.internalAdapter;
	const schedule = await store.findPendingSubscriptionSchedule(subscription.id);
	const phase = schedule?.phases.find((entry) => entry.applied_at === null);
	if (schedule) {
		const target = phase?.items[0];
		if (
			!target ||
			phase?.items.length !== 1 ||
			target.quantity !== item.quantity ||
			targets.get(target.price_id) !== "period_end"
		)
			return {};
	}
	const prices = await store.findPricesByIds([...targets.keys()]);
	const products = await store.findProductsByIds([
		...new Set(prices.map((p) => p.product_id)),
	]);
	const pricesById = new Map(prices.map((price) => [price.id, price]));
	const productsById = new Map(
		products.map((product) => [product.id, product]),
	);
	const options: PlanOption[] = [];
	for (const [id, applyAt] of targets) {
		const price = pricesById.get(id);
		if (
			!price ||
			price.type !== "RECURRING" ||
			!eligibleModel(price.pricing_model) ||
			price.billing_interval !== item.price.billing_interval ||
			(price.billing_interval_count ?? 1) !==
				(item.price.billing_interval_count ?? 1)
		)
			continue;
		const product = productsById.get(price.product_id);
		if (!product || saleAvailability(price, product) !== "available") continue;
		const amount = portalUnitAmount(price, subscription.currency);
		if (amount === null) continue;
		const option: PlanOption = {
			from_price_id: item.price.id,
			price_id: price.id,
			apply_at: applyAt,
			period_end: subscription.current_period_end,
			quantity: item.quantity,
			product_name: product.name,
			currency: subscription.currency,
			unit_amount: amount,
			kind:
				amount > current
					? "upgrade"
					: amount < current
						? "downgrade"
						: "switch",
		};
		if (schedule && phase?.items[0]?.price_id === price.id)
			return { scheduled_plan: option };
		options.push(option);
	}
	return !schedule && options.length ? { plan_changes: options } : {};
}

export async function authorizePortalChange(
	ctx: PortalRouteContext,
	customerId: string,
	current: SubscriptionResponse | null,
	request: CustomerPortalPlanChangeRequest,
) {
	if (!current || current.customer_id !== customerId)
		throw new ApiError(
			"Subscription not found.",
			"SUBSCRIPTION_NOT_FOUND",
			404,
		);
	const { plan_changes } = await portalPlans(ctx, current);
	if (
		!plan_changes?.some(
			(option) =>
				option.from_price_id === request.from_price_id &&
				option.price_id === request.price_id &&
				option.quantity === request.quantity &&
				option.period_end === request.period_end &&
				option.apply_at === request.apply_at,
		)
	)
		throw new ApiError(
			"This plan change is unavailable. Refresh your subscription.",
			"INVALID_STATUS_TRANSITION",
			409,
		);
}
