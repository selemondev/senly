import { billingIntervalSchema } from "../../../../src/lanes/domain/contract";
import type {
	BillingInterval,
	SubscriptionPlan,
	SubscriptionStatus,
	SubscriptionSummary,
} from "../../../../src/lanes/domain/contract";
import { formatMoney } from "../../lib/domain-format";
import { cancelsAtPeriodEnd, subscriptionEnded } from "./actions";

export const SUBSCRIPTION_STATUS_LABELS: Record<SubscriptionStatus, string> = {
	INCOMPLETE: "Incomplete",
	INCOMPLETE_EXPIRED: "Incomplete expired",
	TRIALING: "Trialing",
	ACTIVE: "Active",
	PAST_DUE: "Past due",
	CANCELED: "Canceled",
	UNPAID: "Unpaid",
	PAUSED: "Paused",
};

const INTERVAL_NAMES: Record<BillingInterval, readonly [string, string]> = {
	DAY: ["day", "days"],
	WEEK: ["week", "weeks"],
	MONTH: ["month", "months"],
	YEAR: ["year", "years"],
};

const intervalNames = (
	interval: string,
	fallback: readonly [string, string],
): readonly [string, string] => {
	const parsed = billingIntervalSchema.safeParse(interval.toUpperCase());
	return parsed.success ? INTERVAL_NAMES[parsed.data] : fallback;
};

export type BilledPrice = {
	unitAmount: number | null;
	currency: string;
	interval: string | null;
	intervalCount: number | null;
};

export const formatBilledAmount = (price: BilledPrice): string =>
	price.unitAmount === null
		? "Tiered"
		: formatMoney(price.unitAmount, price.currency);

export const formatBilledCadence = (price: BilledPrice): string | null => {
	if (price.interval === null) return null;
	const raw = price.interval.toLowerCase();
	const [one, many] = intervalNames(price.interval, [raw, raw]);
	const count = price.intervalCount ?? 1;
	return count === 1 ? `Every ${one}` : `Every ${count} ${many}`;
};

export const formatPlanAmount = (plan: SubscriptionPlan | null): string => {
	if (plan === null) return "—";
	if (plan.usageOnly) return "Usage-based";
	const amount =
		plan.amount === null ? "Tiered" : formatMoney(plan.amount, plan.currency);
	if (plan.interval === null) return amount;
	const lowered = plan.interval.toLowerCase();
	const [one, many] = intervalNames(plan.interval, [lowered, `${lowered}s`]);
	const count = plan.intervalCount ?? 1;
	return count === 1 ? `${amount} / ${one}` : `${amount} / ${count} ${many}`;
};

export const planAmountTitle = (
	plan: SubscriptionPlan | null,
): string | undefined => {
	if (plan === null || plan.usageOnly || plan.unitAmount === null)
		return undefined;
	const quantity = plan.billedQuantity ?? plan.quantity;
	if (quantity <= 1 && plan.itemCount <= 1) return undefined;
	const first = `${quantity} × ${formatMoney(plan.unitAmount, plan.currency)}`;
	const others = plan.itemCount - 1;
	if (others <= 0) return first;
	return others === 1
		? `${first} + 1 more item`
		: `${first} + ${others} more items`;
};

export const periodEnd = (
	row: Pick<
		SubscriptionSummary,
		"status" | "cancelAtPeriodEnd" | "canceledAt" | "currentPeriodEnd"
	>,
): { prefix: "Ended" | "Ends" | "Renews"; at: string } | null => {
	if (subscriptionEnded(row.status)) {
		const at = row.cancelAtPeriodEnd
			? (row.currentPeriodEnd ?? row.canceledAt)
			: (row.canceledAt ?? row.currentPeriodEnd);
		return at === null ? null : { prefix: "Ended", at };
	}
	if (row.currentPeriodEnd === null) return null;
	return {
		prefix: cancelsAtPeriodEnd(row) ? "Ends" : "Renews",
		at: row.currentPeriodEnd,
	};
};

export const nextBill = (
	row: Pick<
		SubscriptionSummary,
		| "status"
		| "cancelAtPeriodEnd"
		| "canceledAt"
		| "currentPeriodEnd"
		| "trialEnd"
		| "plan"
	>,
): { at: string; amount: string | null } | null => {
	const end = periodEnd(row);
	if (end === null || end.prefix !== "Renews") return null;
	if (row.status === "PAUSED") return null;
	const at =
		row.status === "TRIALING" && row.trialEnd !== null ? row.trialEnd : end.at;
	const plan = row.plan;
	const amount =
		plan === null || plan.usageOnly || plan.amount === null
			? null
			: formatMoney(plan.amount, plan.currency);
	return { at, amount };
};
