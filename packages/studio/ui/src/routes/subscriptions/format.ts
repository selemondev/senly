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

/**
 * "KES 1,500.00 · Every month". A tiered price carries no unit amount, so it
 * is named rather than priced; a price that does not recur has no cadence.
 */
export const formatBilledPrice = (price: BilledPrice): string => {
	const amount =
		price.unitAmount === null
			? "Tiered"
			: formatMoney(price.unitAmount, price.currency);
	if (price.interval === null) return amount;
	// The lane passes the SDK's interval through as a string; one it does not
	// name yet still reads, lowercased.
	const raw = price.interval.toLowerCase();
	const [one, many] = INTERVAL_NAMES[price.interval.toUpperCase()] ?? [
		raw,
		raw,
	];
	const count = price.intervalCount ?? 1;
	return count === 1
		? `${amount} · Every ${one}`
		: `${amount} · Every ${count} ${many}`;
};
