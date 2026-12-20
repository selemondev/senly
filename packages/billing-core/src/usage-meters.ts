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
	availableCredits?: number;
	billableUsage?: number;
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
	const used = formatNumber(meter.used);
	const unit = meter.unit ? ` ${meter.unit}` : "";
	if (meter.limit === undefined) {
		const details: string[] = [];
		if (meter.availableCredits !== undefined) {
			const credits = formatNumber(meter.availableCredits);
			details.push(
				meter.availableCredits === 1
					? `${credits} credit left`
					: `${credits} credits left`,
			);
		}
		if (meter.billableUsage !== undefined)
			details.push(`${formatNumber(meter.billableUsage)} billable`);
		const status = details.join(" · ");
		return {
			tone: status ? "default" : "unlimited",
			ratio: null,
			used,
			limit: undefined,
			valueText: status
				? `${used}${unit} used, ${status}`
				: `${used}${unit}, no limit`,
			status: status || "No limit",
			width: "0%",
		};
	}
	const limit = formatNumber(meter.limit);
	const ratio = usageRatio(meter.used, meter.limit);
	const tone = usageTone(ratio);
	return {
		tone,
		ratio,
		used,
		limit,
		valueText: `${used} of ${limit}${unit}`,
		status:
			tone === "critical"
				? "Limit reached"
				: `${usagePercent(meter.used, meter.limit)}% used`,
		width: `${Math.min(ratio, 1) * 100}%`,
	};
}
