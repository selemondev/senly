"use client";

import { cn } from "@senly/ui";
import { Button } from "@senly/ui/button";
import { Switch } from "@senly/ui/switch";
import type { ChangeEvent, ReactNode } from "react";
import { useId, useRef, useState } from "react";

import { fill } from "./internal/template";
import {
	type UsageTone,
	usagePercent,
	usageRatio,
	usageTone,
} from "./internal/usage";
import type { UsageMeter } from "./usage-meters";

export type UsageAlertChannel = "sms" | "email";

/** Alert settings for one meter; thresholds are percentages of the meter's limit. */
export type UsageAlertRule = {
	thresholds: number[];
	/** One extra threshold percentage from 1 to 100, or `null` when unset. */
	custom: number | null;
	/** Refuse usage once the limit is reached instead of letting it run over. */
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
	/** Visible lead-in before the threshold chips. */
	alertAt: string;
	custom: string;
	/** Accessible name for the custom input; `{meter}` is replaced. */
	customName: string;
	customInvalid: string;
	/** Appended to a threshold the current usage has already passed. */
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

const defaultLabels: UsageAlertsLabels = {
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

export type UsageAlertsProps = {
	/** Meters without a positive limit are left out: thresholds need a limit to measure against. */
	meters: UsageMeter[];
	value?: UsageAlertsValue;
	defaultValue?: UsageAlertsValue;
	onChange?: (value: UsageAlertsValue) => void;
	/** Adds a Save and Cancel footer; changes count as unsaved until this resolves. */
	onSave?: (value: UsageAlertsValue) => void | Promise<void>;
	/** Threshold percentages offered as chips. */
	presets?: number[];
	/** Shows the custom threshold input on each meter. */
	allowCustom?: boolean;
	/** Shows the "Stop at limit" switch on each meter. */
	allowStopAtLimit?: boolean;
	/** Channels offered; pass an empty array to hide the choice. */
	channels?: UsageAlertChannel[];
	formatNumber?: (n: number) => string;
	labels?: Partial<UsageAlertsLabels>;
	className?: string;
};

type SaveStatus = "idle" | "saving" | "saved" | "error";
type LimitedMeter = UsageMeter & { limit: number };

const DEFAULT_PRESETS = [50, 80, 100];
const DEFAULT_CHANNELS: UsageAlertChannel[] = ["sms", "email"];
const EMPTY_RULE: UsageAlertRule = {
	thresholds: [],
	custom: null,
	stopAtLimit: false,
};
const EMPTY_VALUE: UsageAlertsValue = { rules: {}, channels: [] };

const defaultNumberFormat = new Intl.NumberFormat();
const defaultFormatNumber = (n: number) => defaultNumberFormat.format(n);

/** `null` for an empty field, `undefined` for anything that is not 1 to 100. */
function parseCustom(draft: string): number | null | undefined {
	const trimmed = draft.trim();
	if (trimmed === "") return null;
	if (!/^\d+$/.test(trimmed)) return undefined;
	const n = Number(trimmed);
	return n >= 1 && n <= 100 ? n : undefined;
}

/** An empty rule means the same as no rule, so it is dropped before comparing, emitting or saving. */
function withoutEmptyRules(value: UsageAlertsValue): UsageAlertsValue {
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

// Order-insensitive, so toggling a chip off and on again reads as clean.
function serialize(value: UsageAlertsValue) {
	const rules = Object.entries(withoutEmptyRules(value).rules)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([id, rule]) => [
			id,
			[...rule.thresholds].sort((a, b) => a - b),
			rule.custom,
			rule.stopAtLimit,
		]);
	return JSON.stringify([rules, [...value.channels].sort()]);
}

export function UsageAlerts({
	meters,
	value,
	defaultValue,
	onChange,
	onSave,
	presets = DEFAULT_PRESETS,
	allowCustom = true,
	allowStopAtLimit = true,
	channels = DEFAULT_CHANNELS,
	formatNumber = defaultFormatNumber,
	labels,
	className,
}: UsageAlertsProps) {
	const copy = { ...defaultLabels, ...labels };
	const headingId = useId();
	const descriptionId = useId();
	const channelsId = useId();
	const noChannelId = useId();
	const [uncontrolled, setUncontrolled] = useState(
		defaultValue ?? value ?? EMPTY_VALUE,
	);
	const current = value ?? uncontrolled;
	const [baseline, setBaseline] = useState(current);
	const [status, setStatus] = useState<SaveStatus>("idle");
	const [invalid, setInvalid] = useState<ReadonlySet<string>>(new Set());
	// Cancel remounts the rows so a half-typed custom value is dropped too.
	const [resetKey, setResetKey] = useState(0);
	const saveRun = useRef(0);
	const valueKey = value && serialize(value);
	const [syncedKey, setSyncedKey] = useState(valueKey);
	const [emittedKey, setEmittedKey] = useState<string>();
	// A value the host loads or replaces becomes the clean state; the echo of a change made here does not.
	if (value !== undefined && valueKey !== syncedKey) {
		setSyncedKey(valueKey);
		if (valueKey !== emittedKey) {
			setBaseline(value);
			setInvalid(new Set());
			setResetKey((key) => key + 1);
		}
	}

	const limited = meters.filter(
		(meter): meter is LimitedMeter =>
			meter.limit !== undefined && meter.limit > 0,
	);
	const dirty = serialize(current) !== serialize(baseline);
	const missingChannel = channels.length > 0 && current.channels.length === 0;
	const canSave =
		dirty && status !== "saving" && !missingChannel && invalid.size === 0;

	const commit = (change: UsageAlertsValue) => {
		const next = withoutEmptyRules(change);
		if (value === undefined) setUncontrolled(next);
		else setEmittedKey(serialize(next));
		onChange?.(next);
		if (status === "saved" || status === "error") setStatus("idle");
	};

	const updateRule = (id: string, patch: Partial<UsageAlertRule>) => {
		const rule = current.rules[id] ?? EMPTY_RULE;
		commit({
			...current,
			rules: { ...current.rules, [id]: { ...rule, ...patch } },
		});
	};

	const toggleChannel = (channel: UsageAlertChannel) => {
		const on = current.channels.includes(channel);
		commit({
			...current,
			channels: on
				? current.channels.filter((item) => item !== channel)
				: [...current.channels, channel],
		});
	};

	const setMeterInvalid = (id: string, isInvalid: boolean) => {
		setInvalid((prev) => {
			if (prev.has(id) === isInvalid) return prev;
			const next = new Set(prev);
			if (isInvalid) next.add(id);
			else next.delete(id);
			return next;
		});
	};

	const save = async () => {
		if (!onSave || !canSave) return;
		const run = ++saveRun.current;
		const snapshot = withoutEmptyRules(current);
		const savedFrom = baseline;
		setStatus("saving");
		try {
			await onSave(snapshot);
			if (run !== saveRun.current) return;
			// A value the host replaced while saving is already the clean state.
			setBaseline((prev) => (prev === savedFrom ? snapshot : prev));
			setStatus("saved");
		} catch {
			if (run !== saveRun.current) return;
			setStatus("error");
		}
	};

	const cancel = () => {
		saveRun.current++;
		setInvalid(new Set());
		setResetKey((key) => key + 1);
		commit(baseline);
		setStatus("idle");
	};

	const statusText =
		status === "saving"
			? copy.saving
			: status === "saved"
				? copy.saved
				: status === "error"
					? copy.saveError
					: dirty
						? copy.unsaved
						: "";

	return (
		<section
			aria-labelledby={headingId}
			aria-describedby={descriptionId}
			className={cn("senly-usage-alerts", className)}
		>
			<header className="senly-usage-alerts__header">
				<div className="senly-usage-alerts__heading">
					<h2 id={headingId} className="senly-usage-alerts__title">
						{copy.title}
					</h2>
					<p id={descriptionId} className="senly-usage-alerts__description">
						{copy.description}
					</p>
				</div>
				{channels.length > 0 ? (
					<div className="senly-usage-alerts__channels">
						<span
							id={channelsId}
							className="senly-usage-alerts__channels-label"
						>
							{copy.channels}
						</span>
						<div
							role="group"
							aria-labelledby={channelsId}
							className="senly-usage-alerts__chips"
						>
							{channels.map((channel) => (
								<Chip
									key={channel}
									pressed={current.channels.includes(channel)}
									onToggle={() => toggleChannel(channel)}
								>
									{copy[channel]}
								</Chip>
							))}
						</div>
						{missingChannel ? (
							<p
								id={noChannelId}
								role="status"
								className="senly-usage-alerts__warning"
							>
								{copy.noChannel}
							</p>
						) : null}
					</div>
				) : null}
			</header>

			{limited.length === 0 ? (
				<p className="senly-usage-alerts__empty">{copy.empty}</p>
			) : (
				<ul className="senly-usage-alerts__list">
					{limited.map((meter) => (
						<AlertRow
							key={`${meter.id}:${resetKey}`}
							meter={meter}
							rule={current.rules[meter.id] ?? EMPTY_RULE}
							presets={presets}
							allowCustom={allowCustom}
							allowStopAtLimit={allowStopAtLimit}
							formatNumber={formatNumber}
							copy={copy}
							onChange={(patch) => updateRule(meter.id, patch)}
							onInvalidChange={(isInvalid) =>
								setMeterInvalid(meter.id, isInvalid)
							}
						/>
					))}
				</ul>
			)}

			{onSave ? (
				<footer className="senly-usage-alerts__footer" data-status={status}>
					<p
						role="status"
						aria-live="polite"
						className="senly-usage-alerts__status"
						data-dirty={dirty ? "" : undefined}
					>
						{statusText}
					</p>
					<div className="senly-usage-alerts__actions">
						<Button
							size="sm"
							variant="ghost"
							disabled={!dirty || status === "saving"}
							focusableWhenDisabled
							onClick={cancel}
						>
							{copy.cancel}
						</Button>
						<Button
							size="sm"
							// Focus stays on Save through saving and saved, so it is not dropped to the page.
							disabled={!canSave}
							aria-describedby={missingChannel ? noChannelId : undefined}
							focusableWhenDisabled
							aria-busy={status === "saving" || undefined}
							onClick={save}
						>
							{copy.save}
						</Button>
					</div>
				</footer>
			) : null}
		</section>
	);
}

function Chip({
	pressed,
	onToggle,
	tone,
	reached,
	reachedLabel,
	children,
}: {
	pressed: boolean;
	onToggle: () => void;
	tone?: UsageTone;
	reached?: boolean;
	reachedLabel?: string;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			aria-pressed={pressed}
			className="senly-usage-alerts__chip"
			data-tone={reached ? tone : undefined}
			onClick={onToggle}
		>
			<CheckIcon />
			<span>{children}</span>
			{reached ? (
				<>
					<span aria-hidden="true" className="senly-usage-alerts__dot" />
					<span className="senly-usage-alerts__sr-only">, {reachedLabel}</span>
				</>
			) : null}
		</button>
	);
}

function AlertRow({
	meter,
	rule,
	presets,
	allowCustom,
	allowStopAtLimit,
	formatNumber,
	copy,
	onChange,
	onInvalidChange,
}: {
	meter: LimitedMeter;
	rule: UsageAlertRule;
	presets: number[];
	allowCustom: boolean;
	allowStopAtLimit: boolean;
	formatNumber: (n: number) => string;
	copy: UsageAlertsLabels;
	onChange: (patch: Partial<UsageAlertRule>) => void;
	onInvalidChange: (invalid: boolean) => void;
}) {
	const nameId = useId();
	const customId = useId();
	const customErrorId = useId();
	const noteId = useId();
	const [draft, setDraft] = useState<string | null>(null);
	const ratio = usageRatio(meter.used, meter.limit);
	const percent = ratio * 100;
	const tone = usageTone(ratio);
	const limit = formatNumber(meter.limit);
	const used = formatNumber(meter.used);
	const customText = draft ?? (rule.custom === null ? "" : String(rule.custom));
	const draftInvalid = draft !== null && parseCustom(draft) === undefined;
	const customReached = rule.custom !== null && percent >= rule.custom;

	const togglePreset = (preset: number) => {
		const on = rule.thresholds.includes(preset);
		onChange({
			thresholds: on
				? rule.thresholds.filter((item) => item !== preset)
				: [...rule.thresholds, preset].sort((a, b) => a - b),
		});
	};

	const editCustom = (event: ChangeEvent<HTMLInputElement>) => {
		const next = event.target.value;
		const parsed = parseCustom(next);
		setDraft(next);
		onInvalidChange(parsed === undefined);
		if (parsed !== undefined && parsed !== rule.custom) {
			onChange({ custom: parsed });
		}
	};

	return (
		<li className="senly-usage-alerts__item" data-tone={tone}>
			<div className="senly-usage-alerts__meter">
				<div className="senly-usage-alerts__row">
					<span id={nameId} className="senly-usage-alerts__name">
						{meter.name}
					</span>
					<span className="senly-usage-alerts__value">
						<span className="senly-usage-alerts__used">{used}</span>
						{" / "}
						{limit} {meter.unit}
					</span>
				</div>
				<div
					role="progressbar"
					aria-labelledby={nameId}
					aria-valuemin={0}
					aria-valuemax={meter.limit}
					aria-valuenow={Math.min(meter.used, meter.limit)}
					aria-valuetext={`${used} of ${limit} ${meter.unit}`}
					className="senly-usage-alerts__track"
				>
					<div
						className="senly-usage-alerts__indicator"
						style={{ width: `${Math.min(percent, 100)}%` }}
					/>
				</div>
				<span className="senly-usage-alerts__percent">
					{fill(copy.used, {
						percent: usagePercent(meter.used, meter.limit),
					})}
				</span>
			</div>

			<div className="senly-usage-alerts__controls">
				<div
					role="group"
					aria-label={fill(copy.thresholds, { meter: meter.name })}
					className="senly-usage-alerts__chips"
				>
					<span aria-hidden="true" className="senly-usage-alerts__lead">
						{copy.alertAt}
					</span>
					{presets.map((preset) => (
						<Chip
							key={preset}
							pressed={rule.thresholds.includes(preset)}
							onToggle={() => togglePreset(preset)}
							tone={usageTone(preset / 100)}
							reached={percent >= preset}
							reachedLabel={copy.reached}
						>
							{preset}%
						</Chip>
					))}
					{allowCustom ? (
						<span
							className="senly-usage-alerts__custom"
							data-filled={rule.custom !== null ? "" : undefined}
							data-tone={
								customReached ? usageTone((rule.custom ?? 0) / 100) : undefined
							}
						>
							<label
								htmlFor={customId}
								aria-hidden="true"
								className="senly-usage-alerts__custom-label"
							>
								{copy.custom}
							</label>
							<input
								id={customId}
								type="text"
								inputMode="numeric"
								autoComplete="off"
								maxLength={3}
								placeholder="–"
								aria-label={fill(copy.customName, { meter: meter.name })}
								aria-invalid={draftInvalid || undefined}
								aria-describedby={draftInvalid ? customErrorId : undefined}
								className="senly-usage-alerts__custom-input"
								value={customText}
								onChange={editCustom}
								onBlur={() => {
									if (!draftInvalid) setDraft(null);
								}}
							/>
							<span aria-hidden="true" className="senly-usage-alerts__suffix">
								%
							</span>
							{customReached ? (
								<>
									<span
										aria-hidden="true"
										className="senly-usage-alerts__dot"
									/>
									<span className="senly-usage-alerts__sr-only">
										{rule.custom}% {copy.reached}
									</span>
								</>
							) : null}
						</span>
					) : null}
				</div>
				{draftInvalid ? (
					<p id={customErrorId} className="senly-usage-alerts__error">
						{copy.customInvalid}
					</p>
				) : null}

				{allowStopAtLimit ? (
					<div className="senly-usage-alerts__cap">
						<label className="senly-usage-alerts__cap-label">
							<Switch
								checked={rule.stopAtLimit}
								onCheckedChange={(checked) =>
									onChange({ stopAtLimit: checked })
								}
								aria-describedby={noteId}
							/>
							{copy.stopAtLimit}
						</label>
						<p id={noteId} className="senly-usage-alerts__note">
							{fill(rule.stopAtLimit ? copy.stopOnNote : copy.stopOffNote, {
								limit,
								unit: meter.unit,
							})}
						</p>
					</div>
				) : null}
			</div>
		</li>
	);
}

function CheckIcon() {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			className="senly-usage-alerts__check"
		>
			<path
				d="M3.5 8.5 6.5 11.5 12.5 4.5"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.75"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}
