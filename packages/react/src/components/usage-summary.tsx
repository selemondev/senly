"use client";

import {
	compareToPrevious,
	defaultUsageSummaryLabels,
	fill,
	periodProgress,
	plural,
	projectUsage,
	type UsageSummaryComparison,
	type UsageSummaryDirection,
	usageSummaryFormats,
	type UsageSummaryLabels,
	type UsageSummaryPeriod as CoreUsageSummaryPeriod,
	type UsageSummaryTile,
} from "@senly/billing-core";
import { cn } from "@senly/ui/react";
import type { ReactNode } from "react";
import { useId } from "react";

import { AnimatedNumber, type AnimatedNumberFormat } from "./animated-number";

export type { UsageSummaryComparison, UsageSummaryLabels, UsageSummaryTile };

export type UsageSummaryPeriod = CoreUsageSummaryPeriod<ReactNode>;

export type UsageSummaryProps = {
	spend: number;
	planPrice?: number;
	/** Usage charges expected by period end; defaults to `spend` extrapolated over the period. */
	projectedUsage?: number;
	period: UsageSummaryPeriod;
	comparison?: UsageSummaryComparison;
	notes?: Partial<Record<UsageSummaryTile, ReactNode>>;
	labels?: Partial<UsageSummaryLabels>;
	format?: AnimatedNumberFormat;
	locales?: string;
	className?: string;
};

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
	const copy = { ...defaultUsageSummaryLabels, ...labels };
	const periodLabelId = useId();
	const { money: moneyFormat, percent: percentFormat } = usageSummaryFormats(
		locales,
		format,
	);

	const usage = projectedUsage ?? projectUsage(spend, period);
	const projected = (planPrice ?? 0) + usage;
	const { totalDays, elapsedDays, daysLeft, elapsedRatio } =
		periodProgress(period);

	const compare = (current: number, previous: number | undefined) => {
		const change = compareToPrevious(
			current,
			previous,
			comparison,
			copy,
			percentFormat,
		);
		if (!change) return null;
		const { direction, text } = change;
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

function CompareIcon({ direction }: { direction: UsageSummaryDirection }) {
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
