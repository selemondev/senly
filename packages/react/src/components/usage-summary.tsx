"use client";

import { cn } from "@senly/ui";
import type { ReactNode } from "react";
import { useId } from "react";

import { AnimatedNumber, type AnimatedNumberFormat } from "./animated-number";
import { fill, plural } from "./internal/template";

export type UsageSummaryPeriod = {
	/** Days of the billing period already elapsed, today included. */
	elapsedDays: number;
	totalDays: number;
	/** Date range shown under the progress bar, e.g. "Oct 1 to Oct 31". */
	label?: ReactNode;
	/** Date the next period starts, e.g. "Nov 1". */
	resetsOn?: string;
};

export type UsageSummaryComparison = {
	/** Name of the previous period, e.g. "September". */
	label: string;
	/** Usage charges at the same point of the previous period. */
	spend?: number;
	/** The previous period's final bill. */
	bill?: number;
};

export type UsageSummaryTile = "spend" | "projected" | "period";

export type UsageSummaryLabels = {
	/** Accessible name for the group of tiles. */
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

const defaultLabels: UsageSummaryLabels = {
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

export type UsageSummaryProps = {
	/** Usage charges so far this period. */
	spend: number;
	/** Fixed plan price for the period, added to the projected bill. */
	planPrice?: number;
	/** Usage charges expected by period end; defaults to `spend` extrapolated over the period. */
	projectedUsage?: number;
	period: UsageSummaryPeriod;
	comparison?: UsageSummaryComparison;
	/** Replaces a tile's default note line. */
	notes?: Partial<Record<UsageSummaryTile, ReactNode>>;
	labels?: Partial<UsageSummaryLabels>;
	/** Number format for amounts, e.g. a currency format. */
	format?: AnimatedNumberFormat;
	locales?: string;
	className?: string;
};

type Direction = "up" | "down" | "flat";

function projectUsage(spend: number, period: UsageSummaryPeriod) {
	const elapsed = Math.min(period.elapsedDays, period.totalDays);
	if (elapsed <= 0) return spend;
	return (spend / elapsed) * period.totalDays;
}

export function UsageSummary({
	spend,
	planPrice,
	projectedUsage,
	period,
	comparison,
	notes,
	labels,
	format,
	locales,
	className,
}: UsageSummaryProps) {
	const copy = { ...defaultLabels, ...labels };
	const periodLabelId = useId();
	const moneyFormat = new Intl.NumberFormat(locales, format);
	const percentFormat = new Intl.NumberFormat(locales, {
		style: "percent",
		signDisplay: "exceptZero",
		maximumFractionDigits: 0,
	});

	const usage = projectedUsage ?? projectUsage(spend, period);
	const projected = (planPrice ?? 0) + usage;
	const totalDays = Math.max(period.totalDays, 0);
	const elapsedDays = Math.min(Math.max(period.elapsedDays, 0), totalDays);
	const daysLeft = totalDays - elapsedDays;
	const elapsedRatio = totalDays === 0 ? 1 : elapsedDays / totalDays;

	const compare = (current: number, previous: number | undefined) => {
		if (!comparison || previous === undefined || previous <= 0) return null;
		const change = Math.round(((current - previous) / previous) * 100) / 100;
		const direction: Direction =
			change > 0 ? "up" : change < 0 ? "down" : "flat";
		const text =
			direction === "flat"
				? fill(copy.comparisonFlat, { period: comparison.label })
				: fill(copy.comparison, {
						change: percentFormat.format(change),
						period: comparison.label,
					});
		return (
			<dd className="senly-usage-summary__compare" data-direction={direction}>
				<CompareIcon direction={direction} />
				{text}
			</dd>
		);
	};

	const projectedNote =
		notes?.projected ??
		(planPrice !== undefined
			? fill(copy.projectedBreakdown, {
					plan: moneyFormat.format(planPrice),
					usage: moneyFormat.format(usage),
				})
			: null);
	const resets = period.resetsOn
		? fill(copy.resets, { date: period.resetsOn })
		: null;
	const periodNote =
		notes?.period ??
		(period.label || resets ? (
			<>
				{period.label ? <span>{period.label}</span> : null}
				{resets ? <span>{resets}</span> : null}
			</>
		) : null);

	return (
		<div
			role="group"
			aria-label={copy.title}
			className={cn("senly-usage-summary", className)}
		>
			<dl className="senly-usage-summary__tiles">
				<div className="senly-usage-summary__tile" data-tile="spend">
					<dt className="senly-usage-summary__label">{copy.spend}</dt>
					<dd className="senly-usage-summary__value">
						<AnimatedNumber value={spend} format={format} locales={locales} />
					</dd>
					{notes?.spend ? (
						<dd className="senly-usage-summary__note">{notes.spend}</dd>
					) : null}
					{compare(spend, comparison?.spend)}
				</div>

				<div className="senly-usage-summary__tile" data-tile="projected">
					<dt className="senly-usage-summary__label">{copy.projected}</dt>
					<dd className="senly-usage-summary__value">
						<AnimatedNumber
							value={projected}
							format={format}
							locales={locales}
						/>
					</dd>
					{projectedNote ? (
						<dd className="senly-usage-summary__note">{projectedNote}</dd>
					) : null}
					{compare(projected, comparison?.bill)}
				</div>

				<div className="senly-usage-summary__tile" data-tile="period">
					<dt id={periodLabelId} className="senly-usage-summary__label">
						{copy.period}
					</dt>
					<dd className="senly-usage-summary__value">
						<AnimatedNumber value={daysLeft} locales={locales} />{" "}
						<span className="senly-usage-summary__unit">
							{plural(
								new Intl.PluralRules(locales),
								daysLeft,
								copy.daysLeftOne,
								copy.daysLeftOther,
							)}
						</span>
					</dd>
					<dd className="senly-usage-summary__progress">
						<div
							role="progressbar"
							aria-labelledby={periodLabelId}
							aria-valuemin={0}
							aria-valuemax={totalDays}
							aria-valuenow={elapsedDays}
							aria-valuetext={fill(copy.progress, {
								elapsed: elapsedDays,
								total: totalDays,
							})}
							className="senly-usage-summary__track"
						>
							<div
								className="senly-usage-summary__indicator"
								style={{ width: `${elapsedRatio * 100}%` }}
							/>
						</div>
					</dd>
					{periodNote ? (
						<dd className="senly-usage-summary__note" data-split="">
							{periodNote}
						</dd>
					) : null}
				</div>
			</dl>
		</div>
	);
}

function CompareIcon({ direction }: { direction: Direction }) {
	return (
		<svg
			viewBox="0 0 12 12"
			width="12"
			height="12"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			className="senly-usage-summary__compare-icon"
		>
			{direction === "flat" ? (
				<path d="M2.5 6h7" />
			) : direction === "up" ? (
				<path d="M3.5 8.5l5-5M4.5 3.5h4v4" />
			) : (
				<path d="M3.5 3.5l5 5M8.5 4.5v4h-4" />
			)}
		</svg>
	);
}
