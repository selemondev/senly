"use client";

import {
	formatNumber as defaultFormatNumber,
	meterView,
	metersNearLimit,
	sharedResetDate,
	type UsageMeter,
	USAGE_METERS_DEFAULTS,
} from "@senly/billing-core";
import { cn } from "@senly/ui";
import { Button } from "@senly/ui/button";
import type { ReactNode } from "react";
import { useId } from "react";

import { AnimatedNumber } from "./animated-number";

export type { UsageMeter };

export type UsageMetersProps = {
	meters: UsageMeter[];
	title?: ReactNode;
	period?: string;
	onUpgrade?: () => void;
	formatNumber?: (n: number) => string;
	upgradeLabel?: ReactNode;
	upgradeHint?: ReactNode;
	emptyLabel?: ReactNode;
	className?: string;
};

export function UsageMeters({
	meters,
	title = USAGE_METERS_DEFAULTS.title,
	period,
	onUpgrade,
	formatNumber = defaultFormatNumber,
	upgradeLabel = USAGE_METERS_DEFAULTS.upgradeLabel,
	upgradeHint = USAGE_METERS_DEFAULTS.upgradeHint,
	emptyLabel = USAGE_METERS_DEFAULTS.emptyLabel,
	className,
}: UsageMetersProps) {
	const headingId = useId();
	const sharedReset = sharedResetDate(meters);
	const nearLimit = metersNearLimit(meters);
	const showUpgrade = nearLimit && onUpgrade !== undefined;
	const showFooter = showUpgrade || sharedReset !== undefined;

	return (
		<section
			aria-labelledby={headingId}
			className={cn("senly-usage-meters", className)}
		>
			<header className="senly-usage-meters__header">
				<h2 id={headingId} className="senly-usage-meters__title">
					{title}
				</h2>
				{period ? <p className="senly-usage-meters__period">{period}</p> : null}
			</header>

			{meters.length === 0 ? (
				<p className="senly-usage-meters__empty">{emptyLabel}</p>
			) : (
				<ul className="senly-usage-meters__list">
					{meters.map((meter) => (
						<UsageMeterRow
							key={meter.id}
							meter={meter}
							formatNumber={formatNumber}
							showReset={sharedReset === undefined}
						/>
					))}
				</ul>
			)}

			{showFooter ? (
				<footer className="senly-usage-meters__footer">
					<div className="senly-usage-meters__footer-text">
						{showUpgrade ? (
							<p className="senly-usage-meters__hint">{upgradeHint}</p>
						) : null}
						{sharedReset ? (
							<p className="senly-usage-meters__resets">
								Usage resets on {sharedReset}
							</p>
						) : null}
					</div>
					{showUpgrade ? (
						<Button size="sm" onClick={onUpgrade}>
							{upgradeLabel}
						</Button>
					) : null}
				</footer>
			) : null}
		</section>
	);
}

function UsageMeterRow({
	meter,
	formatNumber,
	showReset,
}: {
	meter: UsageMeter;
	formatNumber: (n: number) => string;
	showReset: boolean;
}) {
	const labelId = useId();
	const { ratio, tone, used, limit, valueText, status, width } = meterView(
		meter,
		formatNumber,
	);
	// A custom formatter can return any string, so only the default format rolls.
	const usedNode =
		formatNumber === defaultFormatNumber ? (
			<AnimatedNumber value={meter.used} />
		) : (
			used
		);

	return (
		<li className="senly-usage-meters__item" data-tone={tone}>
			<div className="senly-usage-meters__row">
				<span id={labelId} className="senly-usage-meters__name">
					{meter.name}
				</span>
				<span className="senly-usage-meters__value">
					{limit === undefined ? (
						<>
							<span className="senly-usage-meters__used">{usedNode}</span>{" "}
							{meter.unit}
						</>
					) : (
						<>
							<span className="senly-usage-meters__used">{usedNode}</span>
							<span className="senly-usage-meters__limit">
								{" / "}
								{limit} {meter.unit}
							</span>
						</>
					)}
				</span>
			</div>
			{ratio !== null && meter.limit !== undefined ? (
				<div
					role="progressbar"
					aria-labelledby={labelId}
					aria-valuemin={0}
					aria-valuemax={meter.limit}
					aria-valuenow={Math.min(meter.used, meter.limit)}
					aria-valuetext={valueText}
					className="senly-usage-meters__track"
				>
					<div className="senly-usage-meters__indicator" style={{ width }} />
				</div>
			) : null}
			<div className="senly-usage-meters__meta">
				{status ? (
					<span className="senly-usage-meters__status">{status}</span>
				) : null}
				{showReset && meter.resetsOn ? (
					<span className="senly-usage-meters__reset">
						Resets {meter.resetsOn}
					</span>
				) : null}
			</div>
		</li>
	);
}
