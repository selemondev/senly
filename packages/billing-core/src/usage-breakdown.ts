import type { AnimatedNumberFormat } from "./format";
import { usageRatio, usageTone, type UsageTone } from "./usage";

export type UsageBreakdownTier = {
	/** Last package the tier covers; `null` for the open-ended last tier. */
	upTo: number | null;
	unitPrice: number;
	/** Charge added once when usage reaches the tier. Defaults to 0. */
	flatPrice?: number;
};

export type UsageBreakdownItem = {
	id: string;
	name: string;
	unit: string;
	used: number;
	/** Quantity the plan includes before overage is billed; omit for pay-as-you-go meters. */
	included?: number;
	unitPrice: number;
	/** Units in one billed package, e.g. 1000 for a price per 1,000 calls; a started package bills in full. Defaults to 1. */
	per?: number;
	/** `"down"` bills only complete packages of `per`. Defaults to `"up"`. */
	round?: "up" | "down";
	/** Price tiers over the billed packages; when set they replace `unitPrice` in the cost. */
	tiers?: readonly UsageBreakdownTier[];
	/** `"volume"` prices every package at the tier the total falls in. Defaults to `"graduated"`. */
	tiersMode?: "graduated" | "volume";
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

function tieredCost(
	tiers: readonly UsageBreakdownTier[],
	mode: UsageBreakdownItem["tiersMode"],
	quantity: number,
): number {
	const ordered = [...tiers].sort(
		(left, right) => (left.upTo ?? Infinity) - (right.upTo ?? Infinity),
	);
	if (mode === "volume") {
		const tier =
			ordered.find(
				(candidate) => candidate.upTo === null || quantity <= candidate.upTo,
			) ?? ordered[ordered.length - 1]!;
		return tier.unitPrice * quantity + (tier.flatPrice ?? 0);
	}
	let previousLimit = 0;
	let remaining = quantity;
	let cost = 0;
	let last = ordered[0]!;
	for (const tier of ordered) {
		if (remaining === 0) break;
		last = tier;
		const units = Math.min(
			remaining,
			tier.upTo === null ? remaining : tier.upTo - previousLimit,
		);
		if (units > 0) {
			cost += tier.unitPrice * units + (tier.flatPrice ?? 0);
			remaining -= units;
		}
		if (tier.upTo !== null) previousLimit = tier.upTo;
	}
	return cost + remaining * last.unitPrice;
}

export function breakdownRow(item: UsageBreakdownItem): UsageBreakdownRow {
	const overage = Math.max(0, item.used - (item.included ?? 0));
	const per = item.per ?? 1;
	const packages =
		item.round === "down"
			? Math.floor(overage / per)
			: Math.ceil(overage / per);
	const cost =
		packages === 0
			? 0
			: item.tiers?.length
				? tieredCost(item.tiers, item.tiersMode, packages)
				: packages * item.unitPrice;
	return {
		item,
		tone:
			item.included === undefined
				? "default"
				: usageTone(usageRatio(item.used, item.included)),
		overage,
		per,
		cost,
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
