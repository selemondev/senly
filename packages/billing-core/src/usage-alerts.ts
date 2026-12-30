import { fill } from "./template";
import { usagePercent, usageRatio, type UsageTone, usageTone } from "./usage";
import type { UsageMeter } from "./usage-meters";

export type UsageAlertChannel = "sms" | "email";

/** Alert settings for one meter; thresholds are percentages of the meter's limit. */
export type UsageAlertRule = {
	thresholds: number[];
	/** One extra threshold percentage from 1 to 100, or `null` when unset. */
	custom: number | null;
	stopAtLimit: boolean;
};

export type UsageAlertsValue = {
	/** Rules keyed by meter id; a missing meter has no alerts. */
	rules: Record<string, UsageAlertRule>;
	channels: UsageAlertChannel[];
};

export type UsageAlertsLabels = {
	title: string;
	description: string;
	/** Accessible name for each meter's threshold group; `{meter}` is replaced. */
	thresholds: string;
	alertAt: string;
	custom: string;
	/** Accessible name for the custom input; `{meter}` is replaced. */
	customName: string;
	customInvalid: string;
	reached: string;
	/** `{percent}` is replaced. */
	used: string;
	stopAtLimit: string;
	/** Shown while the hard cap is on; `{limit}` and `{unit}` are replaced. */
	stopOnNote: string;
	/** Shown while the hard cap is off; `{limit}` and `{unit}` are replaced. */
	stopOffNote: string;
	channels: string;
	sms: string;
	email: string;
	noChannel: string;
	unsaved: string;
	save: string;
	cancel: string;
	saving: string;
	saved: string;
	saveError: string;
	empty: string;
};

export const defaultUsageAlertsLabels: UsageAlertsLabels = {
	title: "Usage alerts",
	description: "Get a notification when usage reaches a share of the limit.",
	thresholds: "Alert thresholds for {meter}",
	alertAt: "Alert at",
	custom: "Custom",
	customName: "Custom threshold for {meter}, in percent",
	customInvalid: "Enter a whole number from 1 to 100.",
	reached: "reached",
	used: "{percent}% used",
	stopAtLimit: "Stop at limit",
	stopOnNote: "Usage stops at {limit} {unit} until the limit resets.",
	stopOffNote: "Usage can continue past {limit} {unit}.",
	channels: "Notify by",
	sms: "SMS",
	email: "Email",
	noChannel: "Choose at least one channel.",
	unsaved: "Unsaved changes",
	save: "Save",
	cancel: "Cancel",
	saving: "Saving…",
	saved: "Saved",
	saveError: "Could not save. Try again.",
	empty: "No metered limits to set alerts for.",
};

export type UsageAlertsSaveStatus = "idle" | "saving" | "saved" | "error";

export type UsageAlertMeter = UsageMeter & { limit: number };

export const DEFAULT_USAGE_ALERT_PRESETS: number[] = [50, 80, 100];
/** Senly delivers usage alerts by email only; offer `sms` when the host app sends it. */
export const DEFAULT_USAGE_ALERT_CHANNELS: UsageAlertChannel[] = ["email"];
export const EMPTY_USAGE_ALERT_RULE: UsageAlertRule = {
	thresholds: [],
	custom: null,
	stopAtLimit: false,
};
export const EMPTY_USAGE_ALERTS_VALUE: UsageAlertsValue = {
	rules: {},
	channels: [],
};

/** Parses the custom threshold input: `null` when empty, `undefined` when invalid. */
export function parseUsageAlertCustom(
	draft: string,
): number | null | undefined {
	const trimmed = draft.trim();
	if (trimmed === "") return null;
	if (!/^\d+$/.test(trimmed)) return undefined;
	const n = Number(trimmed);
	return n >= 1 && n <= 100 ? n : undefined;
}

/** Drops rules with no thresholds, custom threshold or hard cap. */
export function withoutEmptyUsageAlertRules(
	value: UsageAlertsValue,
): UsageAlertsValue {
	return {
		...value,
		rules: Object.fromEntries(
			Object.entries(value.rules).filter(
				([, rule]) =>
					rule.thresholds.length > 0 ||
					rule.custom !== null ||
					rule.stopAtLimit,
			),
		),
	};
}

export function serializeUsageAlerts(value: UsageAlertsValue): string {
	const rules = Object.entries(withoutEmptyUsageAlertRules(value).rules)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([id, rule]) => [
			id,
			[...rule.thresholds].sort((a, b) => a - b),
			rule.custom,
			rule.stopAtLimit,
		]);
	return JSON.stringify([rules, [...value.channels].sort()]);
}

/** Meters with a positive limit. */
export function limitedUsageMeters(
	meters: readonly UsageMeter[],
): UsageAlertMeter[] {
	return meters.filter(
		(meter): meter is UsageAlertMeter =>
			meter.limit !== undefined && meter.limit > 0,
	);
}

export function toggleUsageAlertThreshold(
	thresholds: readonly number[],
	preset: number,
): number[] {
	return thresholds.includes(preset)
		? thresholds.filter((item) => item !== preset)
		: [...thresholds, preset].sort((a, b) => a - b);
}

export function toggleUsageAlertChannel(
	channels: readonly UsageAlertChannel[],
	channel: UsageAlertChannel,
): UsageAlertChannel[] {
	return channels.includes(channel)
		? channels.filter((item) => item !== channel)
		: [...channels, channel];
}

/** Channels to show: those offered, then any others saved or selected, so each can be turned off. */
export function visibleUsageAlertChannels(
	offered: readonly UsageAlertChannel[],
	saved: UsageAlertsValue,
	current: UsageAlertsValue,
): UsageAlertChannel[] {
	return [...new Set([...offered, ...saved.channels, ...current.channels])];
}

export function usageAlertThresholdReached(
	percent: number,
	threshold: number | null,
): boolean {
	return threshold !== null && percent >= threshold;
}

export function usageAlertThresholdTone(threshold: number): UsageTone {
	return usageTone(threshold / 100);
}

export type UsageAlertMeterView = {
	/** Unrounded share of the limit used, in percent. */
	percent: number;
	tone: UsageTone;
	used: string;
	limit: string;
	valueNow: number;
	valueText: string;
	/** Width of the progress indicator, clamped between 0% and 100%. */
	width: string;
	usedLabel: string;
};

export function usageAlertMeterView(
	meter: UsageAlertMeter,
	formatNumber: (n: number) => string,
	labels: Pick<UsageAlertsLabels, "used">,
): UsageAlertMeterView {
	const ratio = usageRatio(meter.used, meter.limit);
	const percent = ratio * 100;
	const used = formatNumber(meter.used);
	const limit = formatNumber(meter.limit);
	return {
		percent,
		tone: usageTone(ratio),
		used,
		limit,
		valueNow: Math.max(0, Math.min(meter.used, meter.limit)),
		valueText: `${used} of ${limit} ${meter.unit}`,
		width: `${Math.max(0, Math.min(percent, 100))}%`,
		usedLabel: fill(labels.used, {
			percent: usagePercent(meter.used, meter.limit),
		}),
	};
}

export function usageAlertStopNote(
	labels: Pick<UsageAlertsLabels, "stopOnNote" | "stopOffNote">,
	stopAtLimit: boolean,
	limit: string,
	unit: string,
): string {
	return fill(stopAtLimit ? labels.stopOnNote : labels.stopOffNote, {
		limit,
		unit,
	});
}

export function usageAlertsStatusText(
	status: UsageAlertsSaveStatus,
	dirty: boolean,
	labels: Pick<UsageAlertsLabels, "saving" | "saved" | "saveError" | "unsaved">,
): string {
	return status === "saving"
		? labels.saving
		: status === "saved"
			? labels.saved
			: status === "error"
				? labels.saveError
				: dirty
					? labels.unsaved
					: "";
}
