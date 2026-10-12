import type { AnimatedNumberFormat } from "./format";
import { usageRatio, usageTone, type UsageTone } from "./usage";

export type UsageBreakdownItem = {
	id: string;
	name: string;
	unit: string;
	used: number;
	/** Quantity the plan includes before overage is billed; omit for pay-as-you-go meters. */
	included?: number;
	unitPrice: number;
	/** Units the price covers, e.g. 1000 for a price per 1,000 calls; cost is prorated. Defaults to 1. */
	per?: number;
};

export type UsageBreakdownPlan = {
	name: string;
	price: number;
};

export type UsageBreakdownLabels = {
	title: string;
	meter: string;
	included: string;
	used: string;
	overage: string;
	rate: string;
	cost: string;
	usageCharges: string;
	basePrice: string;
	total: string;
	empty: string;
	noneIncluded: string;
	/** Share of the included quantity used; `{percent}` is replaced with the number. */
	usedPercent: string;
};

export const defaultUsageBreakdownLabels: UsageBreakdownLabels = {
	title: "Usage breakdown",
	meter: "Meter",
	included: "Included",
	used: "Used",
	overage: "Overage",
	rate: "Rate",
	cost: "Cost",
	usageCharges: "Usage charges",
	basePrice: "Base price",
	total: "Estimated total",
	empty: "No usage this period.",
	noneIncluded: "None",
	usedPercent: "{percent}% used",
};

/** Columns before the amount column; footer labels span them. */
export const USAGE_BREAKDOWN_LABEL_COLUMNS = 5;

export type UsageBreakdownRow = {
	item: UsageBreakdownItem;
	tone: UsageTone;
	overage: number;
	per: number;
	cost: number;
};

export function breakdownRow(item: UsageBreakdownItem): UsageBreakdownRow {
	const overage = Math.max(0, item.used - (item.included ?? 0));
	const per = item.per ?? 1;
	return {
		item,
		// Pay-as-you-go meters have nothing to run out of, so they stay neutral.
		tone:
			item.included === undefined
				? "default"
				: usageTone(usageRatio(item.used, item.included)),
		overage,
		per,
		cost: (overage / per) * item.unitPrice,
	};
}

export type UsageBreakdownTotals = {
	usageCharges: number;
	total: number;
};

export function breakdownTotals(
	rows: readonly UsageBreakdownRow[],
	plan: UsageBreakdownPlan | undefined,
): UsageBreakdownTotals {
	const usageCharges = rows.reduce((sum, row) => sum + row.cost, 0);
	return { usageCharges, total: usageCharges + (plan?.price ?? 0) };
}

export type UsageBreakdownFormats = {
	numbers: Intl.NumberFormat;
	rates: { format(value: number): string };
};

export function usageBreakdownFormats(
	locales: string | undefined,
	format: AnimatedNumberFormat | undefined,
): UsageBreakdownFormats {
	const precision = Math.max(2, format?.maximumFractionDigits ?? 2);
	const byDigits = new Map<number, Intl.NumberFormat>();
	return {
		numbers: new Intl.NumberFormat(locales),
		// Rates are often fractions of the money format's precision: keep cents unless the rate is
		// whole, and add digits until a sub-cent price shows two significant ones instead of $0.
		rates: {
			format(value) {
				const magnitude = Math.abs(value);
				const digits =
					magnitude > 0 && magnitude < 1
						? Math.min(
								20,
								Math.max(precision, 1 - Math.floor(Math.log10(magnitude))),
							)
						: precision;
				let formatter = byDigits.get(digits);
				if (!formatter) {
					formatter = new Intl.NumberFormat(locales, {
						...format,
						minimumFractionDigits: 2,
						maximumFractionDigits: digits,
						trailingZeroDisplay: "stripIfInteger",
					});
					byDigits.set(digits, formatter);
				}
				return formatter.format(value);
			},
		},
	};
}
