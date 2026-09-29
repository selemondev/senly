import type { SubscriptionStatus } from "../../../../src/lanes/domain/contract";
import { formatMoney } from "../../lib/domain-format";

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
