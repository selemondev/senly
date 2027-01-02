import { ApiError } from "@senly/errors";

import { saleAvailability } from "@/core/prices/availability";
import type {
	CustomerPortalPlanChangeRequest,
	CustomerPortalSubscription,
	SubscriptionResponse,
} from "@/core/schemas";
import { schedulePriceProblem } from "@/core/subscriptions/schedule-phases";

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

const BATCH_SIZE = 500;

async function loadById<T extends { id: string }>(
	ids: Iterable<string>,
	load: (ids: string[]) => Promise<T[]>,
) {
	const result = new Map<string, T>();
	const keys = [...ids];
	for (let i = 0; i < keys.length; i += BATCH_SIZE) {
		const rows = await load(keys.slice(i, i + BATCH_SIZE));
		for (const row of rows) result.set(row.id, row);
	}
	return result;
}

function currentPlan(subscription: SubscriptionResponse) {
	const [item] = subscription.items;
	if (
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
		return;
	const unit = portalUnitAmount(item.price, subscription.currency);
	if (unit === null || !Number.isSafeInteger(unit * item.quantity)) return;
	return { subscription, item, total: unit * item.quantity };
}

export async function portalPlans(
	ctx: PortalRouteContext,
	subscriptions: readonly SubscriptionResponse[],
) {
	const store = ctx.context.internalAdapter;
	const current = new Map<
		string,
		NonNullable<ReturnType<typeof currentPlan>>
	>();
	const productIds = new Set<string>();
	for (const subscription of subscriptions) {
		const plan = currentPlan(subscription);
		if (plan) current.set(subscription.id, plan);
		for (const item of subscription.items)
			productIds.add(item.price.product_id);
	}
	const phases = await loadById(
		current.keys(),
		store.findPendingSubscriptionPhases,
	);
	const priceIds = new Set<string>();
	const sources = new Set<string>();
	for (const { subscription, item } of current.values()) {
		const phase = phases.get(subscription.id);
		if (!phase) sources.add(item.price.id);
		else if (phase.items.length === 1) priceIds.add(phase.items[0]!.price_id);
	}
	const rules = new Map<string, Map<string, PlanOption["apply_at"]> | null>();
	for (const { fromPriceId, toPriceId, applyAt } of ctx.context.options
		.customerPortal?.planChanges ?? []) {
		if (
			!sources.has(fromPriceId) ||
			fromPriceId === toPriceId ||
			(applyAt !== "now" && applyAt !== "period_end")
		)
			continue;
		const targets = rules.get(fromPriceId);
		if (targets === null) continue;
		if (!targets) rules.set(fromPriceId, new Map([[toPriceId, applyAt]]));
		else if (targets.has(toPriceId) && targets.get(toPriceId) !== applyAt)
			rules.set(fromPriceId, null);
		else targets.set(toPriceId, applyAt);
	}
	for (const targets of rules.values()) {
		if (targets) for (const id of targets.keys()) priceIds.add(id);
	}
	const prices = await loadById(priceIds, (ids) =>
		store.findPricesByIds(ids, { includeArchived: phases.size > 0 }),
	);
	for (const price of prices.values()) productIds.add(price.product_id);
	const products = await loadById(productIds, store.findProductsByIds);

	function choicesFor(subscriptionId: string): PlanChoices {
		const plan = current.get(subscriptionId);
		if (!plan) return {};
		const { item, total, subscription } = plan;
		const phase = phases.get(subscription.id);
		function optionFor(
			id: string,
			applyAt: PlanOption["apply_at"],
			quantity: number,
		): PlanOption | undefined {
			const price = prices.get(id);
			if (
				!price ||
				price.type !== "RECURRING" ||
				!eligibleModel(price.pricing_model) ||
				price.billing_interval !== item.price.billing_interval ||
				(price.billing_interval_count ?? 1) !==
					(item.price.billing_interval_count ?? 1)
			)
				return;
			const product = products.get(price.product_id);
			if (
				!product ||
				(!phase && saleAvailability(price, product) !== "available")
			)
				return;
			const unit = portalUnitAmount(price, subscription.currency);
			if (unit === null || !Number.isSafeInteger(unit * quantity)) return;
			const next = unit * quantity;
			return {
				from_price_id: item.price.id,
				price_id: price.id,
				apply_at: applyAt,
				period_end: phase?.start_date ?? subscription.current_period_end,
				quantity,
				product_name: product.name,
				currency: subscription.currency,
				unit_amount: unit,
				kind: next > total ? "upgrade" : next < total ? "downgrade" : "switch",
			};
		}
		if (phase) {
			const [target] = phase.items;
			if (!target || phase.items.length !== 1) return {};
			const price = prices.get(target.price_id);
			if (
				schedulePriceProblem(
					[{ price_id: target.price_id, price: price ?? null }],
					item.price,
					new Set([item.price.id]),
				)
			)
				return {};
			const scheduled = optionFor(
				target.price_id,
				"period_end",
				target.quantity,
			);
			return scheduled ? { scheduled_plan: scheduled } : {};
		}
		const options: PlanOption[] = [];
		for (const [id, applyAt] of rules.get(item.price.id) ?? []) {
			const option = optionFor(id, applyAt, item.quantity);
			if (option) options.push(option);
		}
		return options.length ? { plan_changes: options } : {};
	}
	return { products, choicesFor };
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
	const { choicesFor } = await portalPlans(ctx, [current]);
	const { plan_changes } = choicesFor(current.id);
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
