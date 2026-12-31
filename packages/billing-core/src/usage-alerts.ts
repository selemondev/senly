import { fill } from "./template";
import { usagePercent, usageRatio, type UsageTone, usageTone } from "./usage";
import type { UsageMeter } from "./usage-meters";

export type UsageAlertChannel =
	| "sms"
	| "email"
	| (string & Record<never, never>);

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
	channelName?: (channel: UsageAlertChannel) => string | undefined;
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

function activeRules(value: UsageAlertsValue) {
	return Object.entries(value.rules).filter(
		([, rule]) =>
			rule.thresholds.length > 0 || rule.custom !== null || rule.stopAtLimit,
	);
}

/** Drops rules with no thresholds, custom threshold or hard cap. */
export function withoutEmptyUsageAlertRules(
	value: UsageAlertsValue,
): UsageAlertsValue {
	return {
		...value,
		rules: Object.fromEntries(activeRules(value)),
	};
}

export function serializeUsageAlerts(value: UsageAlertsValue): string {
	const rules = activeRules(value)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([id, rule]) => [
			id,
			[...rule.thresholds].sort((a, b) => a - b),
			rule.custom,
			rule.stopAtLimit,
		]);
	return JSON.stringify([rules, [...value.channels].sort()]);
}

function sameSelections<T extends number | string>(a: T[], b: T[]) {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	if (a.every((item, index) => item === b[index])) return true;
	const sorted = [...b].sort();
	return [...a].sort().every((item, index) => item === sorted[index]);
}

export function usageAlertRuleFor(value: UsageAlertsValue, id: string) {
	return Object.hasOwn(value.rules, id)
		? (value.rules[id] ?? EMPTY_USAGE_ALERT_RULE)
		: EMPTY_USAGE_ALERT_RULE;
}

function usageAlertsChanged(
	current: UsageAlertsValue,
	baseline: UsageAlertsValue,
) {
	if (!sameSelections(current.channels, baseline.channels)) return true;
	if (current.rules === baseline.rules) return false;
	const ids = new Set([
		...Object.keys(current.rules),
		...Object.keys(baseline.rules),
	]);
	for (const id of ids) {
		const rule = usageAlertRuleFor(current, id);
		const previous = usageAlertRuleFor(baseline, id);
		if (rule === previous) continue;
		if (
			rule.custom !== previous.custom ||
			rule.stopAtLimit !== previous.stopAtLimit ||
			!sameSelections(rule.thresholds, previous.thresholds)
		)
			return true;
	}
	return false;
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

export function activeUsageAlertErrors(
	invalid: ReadonlySet<string>,
	meters: readonly UsageAlertMeter[],
	allowCustom: boolean,
): ReadonlySet<string> {
	if (!invalid.size) return invalid;
	const active = new Set<string>();
	if (allowCustom) {
		for (const { id } of meters) {
			if (invalid.has(id)) active.add(id);
			if (active.size === invalid.size) return invalid;
		}
	}
	return active;
}

function channelLabel(channel: UsageAlertChannel, labels: UsageAlertsLabels) {
	if (channel === "email") return labels.email;
	if (channel === "sms") return labels.sms;
	const custom = labels.channelName?.(channel)?.trim();
	if (custom) return custom;
	if (channel === "whatsapp") return "WhatsApp";
	return (
		channel
			.replace(/[@/._:-]+/g, " ")
			.replace(/\b[a-z]/g, (letter) => letter.toUpperCase())
			.trim() || channel
	);
}

export function usageAlertsFormState({
	current,
	baseline,
	channels,
	labels = defaultUsageAlertsLabels,
	hasMeters,
	hasSave,
	invalid,
	status,
}: {
	current: UsageAlertsValue;
	baseline: UsageAlertsValue;
	channels: readonly UsageAlertChannel[];
	labels?: UsageAlertsLabels;
	hasMeters: boolean;
	hasSave: boolean;
	invalid: boolean;
	status: UsageAlertsSaveStatus;
}) {
	const selected = new Set(current.channels);
	const visibleChannels =
		hasMeters && channels.length
			? Array.from(
					new Set([
						...channels,
						...(hasSave ? baseline.channels : []),
						...current.channels,
					]),
					(channel) => ({
						channel,
						label: channelLabel(channel, labels),
						pressed: selected.has(channel),
					}),
				)
			: [];
	const missingChannel =
		visibleChannels.length > 0 && current.channels.length === 0;
	const dirty = hasSave && (invalid || usageAlertsChanged(current, baseline));
	return {
		visibleChannels,
		missingChannel,
		dirty,
		status: status === "saved" && dirty ? "idle" : status,
		canSave: dirty && status !== "saving" && !missingChannel && !invalid,
	};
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
