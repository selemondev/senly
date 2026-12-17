import type { AnimatedNumberFormat } from "./format";
import { fill } from "./template";

export type UsageSummaryPeriod<Node = string> = {
	/** Days of the billing period already elapsed, today included. */
	elapsedDays: number;
	totalDays: number;
	label?: Node;
	resetsOn?: string;
};

export type UsageSummaryComparison = {
	label: string;
	/** Usage charges at the same point of the previous period. */
	spend?: number;
	bill?: number;
};

export type UsageSummaryTile = "spend" | "projected" | "period";

export type UsageSummaryLabels = {
	title: string;
	spend: string;
	projected: string;
	period: string;
	/** Unit after the number of days left, chosen by the locale's plural rules. */
	daysLeftOne: string;
	daysLeftOther: string;
	/** Spoken value of the period bar; `{elapsed}` and `{total}` are replaced. */
	progress: string;
	/** `{plan}` and `{usage}` are replaced with formatted amounts. */
	projectedBreakdown: string;
	/** `{date}` is replaced with `period.resetsOn`. */
	resets: string;
	/** `{change}` is a signed percentage, `{period}` the comparison label. */
	comparison: string;
	/** Shown when the change rounds to 0%; `{period}` is replaced. */
	comparisonFlat: string;
};

export const defaultUsageSummaryLabels: UsageSummaryLabels = {
	title: "Billing period summary",
	spend: "Spend so far",
	projected: "Projected bill",
	period: "Billing period",
	daysLeftOne: "day left",
	daysLeftOther: "days left",
	progress: "Day {elapsed} of {total}",
	projectedBreakdown: "Plan {plan} + usage {usage}",
	resets: "Resets {date}",
	comparison: "{change} vs {period}",
	comparisonFlat: "Same as {period}",
};

export type UsageSummaryDirection = "up" | "down" | "flat";

export type UsageSummaryFormats = {
	money: Intl.NumberFormat;
	percent: Intl.NumberFormat;
};

export function usageSummaryFormats(
	locales: string | undefined,
	format: AnimatedNumberFormat | undefined,
): UsageSummaryFormats {
	return {
		money: new Intl.NumberFormat(locales, format),
		percent: new Intl.NumberFormat(locales, {
			style: "percent",
			signDisplay: "exceptZero",
			maximumFractionDigits: 0,
		}),
	};
}

/** Extrapolates usage so far over the whole period. */
export function projectUsage<Node>(
	spend: number,
	period: UsageSummaryPeriod<Node>,
): number {
	const elapsed = Math.min(period.elapsedDays, period.totalDays);
	if (elapsed <= 0) return spend;
	return (spend / elapsed) * period.totalDays;
}

export type UsageSummaryProgress = {
	totalDays: number;
	elapsedDays: number;
	daysLeft: number;
	elapsedRatio: number;
};

export function periodProgress<Node>(
	period: UsageSummaryPeriod<Node>,
): UsageSummaryProgress {
	const totalDays = Math.max(period.totalDays, 0);
	const elapsedDays = Math.min(Math.max(period.elapsedDays, 0), totalDays);
	return {
		totalDays,
		elapsedDays,
		daysLeft: totalDays - elapsedDays,
		elapsedRatio: totalDays === 0 ? 1 : elapsedDays / totalDays,
	};
}

export type UsageSummaryChange = {
	direction: UsageSummaryDirection;
	text: string;
};

/** Null when there is nothing positive to compare against. */
export function compareToPrevious(
	current: number,
	previous: number | undefined,
	comparison: UsageSummaryComparison | undefined,
	labels: UsageSummaryLabels,
	percent: Intl.NumberFormat,
): UsageSummaryChange | null {
	if (!comparison || previous === undefined || previous <= 0) return null;
	const change = Math.round(((current - previous) / previous) * 100) / 100;
	const direction: UsageSummaryDirection =
		change > 0 ? "up" : change < 0 ? "down" : "flat";
	const text =
		direction === "flat"
			? fill(labels.comparisonFlat, { period: comparison.label })
			: fill(labels.comparison, {
					change: percent.format(change),
					period: comparison.label,
				});
	return { direction, text };
}
