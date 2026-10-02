import type {
	SubscriptionPlan,
	SubscriptionStatus,
	SubscriptionSummary,
} from "../../../../src/lanes/domain/contract";
import { formatListDate, formatMoney } from "../../lib/domain-format";
import { cancelsAtPeriodEnd } from "./actions";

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

const INTERVAL_NAMES: Record<string, [string, string]> = {
	DAY: ["day", "days"],
	WEEK: ["week", "weeks"],
	MONTH: ["month", "months"],
	YEAR: ["year", "years"],
};

/** What a plan or item bills, as the lane reads it off the price. */
export type BilledPrice = {
	unitAmount: number | null;
	currency: string;
	interval: string | null;
	intervalCount: number | null;
};

/** A tiered price carries no unit amount, so it is named rather than priced. */
export const formatBilledAmount = (price: BilledPrice): string =>
	price.unitAmount === null
		? "Tiered"
		: formatMoney(price.unitAmount, price.currency);

/** "Every month", "Every 3 months"; `null` for a price that does not recur. */
export const formatBilledCadence = (price: BilledPrice): string | null => {
	if (price.interval === null) return null;
	// The lane passes the SDK's interval through as a string; one it does not
	// name yet still reads, lowercased.
	const raw = price.interval.toLowerCase();
	const [one, many] = INTERVAL_NAMES[price.interval.toUpperCase()] ?? [
		raw,
		raw,
	];
	const count = price.intervalCount ?? 1;
	return count === 1 ? `Every ${one}` : `Every ${count} ${many}`;
};

/**
 * "KES 36,000.00 / month": what the subscription bills each period.
 * "Usage-based" when every item is metered, as usage has no fixed amount.
 */
export const formatPlanAmount = (plan: SubscriptionPlan | null): string => {
	if (plan === null) return "—";
	if (plan.usageOnly) return "Usage-based";
	const amount =
		plan.amount === null ? "Tiered" : formatMoney(plan.amount, plan.currency);
	if (plan.interval === null) return amount;
	const lowered = plan.interval.toLowerCase();
	const [one, many] = INTERVAL_NAMES[plan.interval.toUpperCase()] ?? [
		lowered,
		`${lowered}s`,
	];
	const count = plan.intervalCount ?? 1;
	return count === 1 ? `${amount} / ${one}` : `${amount} / ${count} ${many}`;
};

/** How the amount is made up, for its title: "3 × KES 12,000.00", plus the other items it sums. */
export const planAmountTitle = (
	plan: SubscriptionPlan | null,
): string | undefined => {
	if (plan === null || plan.usageOnly || plan.unitAmount === null)
		return undefined;
	if (plan.quantity <= 1 && plan.itemCount <= 1) return undefined;
	const first = `${plan.quantity} × ${formatMoney(plan.unitAmount, plan.currency)}`;
	const others = plan.itemCount - 1;
	if (others <= 0) return first;
	return others === 1
		? `${first} + 1 more item`
		: `${first} + ${others} more items`;
};

/** The status cell's note: when a cancelling plan stops, or a trial ends. */
export const subscriptionStatusNote = (
	row: Pick<
		SubscriptionSummary,
		"status" | "cancelAtPeriodEnd" | "currentPeriodEnd" | "trialEnd"
	>,
	now: Date,
): string | null => {
	if (cancelsAtPeriodEnd(row) && row.currentPeriodEnd !== null) {
		return `Cancels ${formatListDate(row.currentPeriodEnd, now)}`;
	}
	if (row.status === "TRIALING" && row.trialEnd !== null) {
		return `Trial ends ${formatListDate(row.trialEnd, now)}`;
	}
	return null;
};

/** What happens at the period's end, so the cell says "Renews", not just a date. */
export const periodEnd = (
	row: Pick<
		SubscriptionSummary,
		"status" | "cancelAtPeriodEnd" | "canceledAt" | "currentPeriodEnd"
	>,
): { prefix: "Ended" | "Ends" | "Renews"; at: string } | null => {
	if (row.status === "CANCELED" || row.status === "INCOMPLETE_EXPIRED") {
		// `canceledAt` is when the cancel was asked for; a period-end cancel
		// actually ended at the period's end.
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
