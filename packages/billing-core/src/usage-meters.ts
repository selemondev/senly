import {
	usagePercent,
	usageRatio,
	usageTone,
	type UsageTone,
	WARNING_RATIO,
} from "./usage";

export type UsageMeter = {
	id: string;
	name: string;
	used: number;
	limit?: number;
	unit: string;
	resetsOn?: string;
};

export type MeterTone = UsageTone | "unlimited";

export const USAGE_METERS_DEFAULTS = {
	title: "Usage",
	upgradeLabel: "Upgrade plan",
	upgradeHint: "You are close to a limit on your current plan.",
	emptyLabel: "No usage to show yet.",
} as const;

/** The reset date every meter shares, or undefined when they differ. */
export function sharedResetDate(
	meters: readonly UsageMeter[],
): string | undefined {
	const first = meters[0]?.resetsOn;
	if (!first) return undefined;
	return meters.every((meter) => meter.resetsOn === first) ? first : undefined;
}

export function metersNearLimit(meters: readonly UsageMeter[]): boolean {
	return meters.some(
		(meter) =>
			meter.limit !== undefined &&
			usageRatio(meter.used, meter.limit) >= WARNING_RATIO,
	);
}

export type MeterView = {
	tone: MeterTone;
	/** Null for meters without a limit. */
	ratio: number | null;
	used: string;
	limit: string | undefined;
	valueText: string;
	status: string;
	/** Width of the progress indicator, capped at 100%. */
	width: string;
};

export function meterView(
	meter: UsageMeter,
	formatNumber: (n: number) => string,
): MeterView {
	const ratio =
		meter.limit === undefined ? null : usageRatio(meter.used, meter.limit);
	const tone: MeterTone = ratio === null ? "unlimited" : usageTone(ratio);
	const used = formatNumber(meter.used);
	const limit =
		meter.limit === undefined ? undefined : formatNumber(meter.limit);
	const unit = meter.unit ? ` ${meter.unit}` : "";
	const valueText =
		limit === undefined
			? `${used}${unit}, no limit`
			: `${used} of ${limit}${unit}`;
	const status =
		tone === "critical"
			? "Limit reached"
			: meter.limit === undefined
				? "No limit"
				: `${usagePercent(meter.used, meter.limit)}% used`;
	return {
		tone,
		ratio,
		used,
		limit,
		valueText,
		status,
		width: `${Math.min(ratio ?? 0, 1) * 100}%`,
	};
}
