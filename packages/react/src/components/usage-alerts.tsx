"use client";

import {
	activeUsageAlertErrors,
	DEFAULT_USAGE_ALERT_CHANNELS,
	DEFAULT_USAGE_ALERT_PRESETS,
	defaultUsageAlertsLabels,
	emitUsageAlertsValue,
	EMPTY_USAGE_ALERTS_VALUE,
	fill,
	formatNumber as defaultFormatNumber,
	limitedUsageMeters,
	parseUsageAlertCustom,
	receiveUsageAlertsValue,
	startUsageAlertsValueSync,
	toggleUsageAlertChannel,
	toggleUsageAlertThreshold,
	type UsageAlertChannel,
	type UsageAlertMeter,
	usageAlertMeterView,
	type UsageAlertRule,
	type UsageAlertsLabels,
	usageAlertRuleFor,
	usageAlertsFormState,
	usageAlertsSaveMachine,
	usageAlertStopNote,
	usageAlertsStatusText,
	type UsageAlertsValue,
	usageAlertThresholdReached,
	usageAlertThresholdTone,
	type UsageMeter,
	type UsageTone,
	withoutEmptyUsageAlertRules,
} from "@senly/billing-core";
import { cn } from "@senly/ui/react";
import { Button } from "@senly/ui/react/button";
import { Switch } from "@senly/ui/react/switch";
import { Toggle } from "@senly/ui/react/toggle";
import type { ChangeEvent, ReactNode } from "react";
import { useEffect, useId, useState } from "react";

import { useMachineActor } from "./internal/machine-actor";

export type {
	UsageAlertChannel,
	UsageAlertRule,
	UsageAlertsLabels,
	UsageAlertsValue,
};

export type UsageAlertsProps = {
	/** Meters to alert on; meters without a positive limit are left out. */
	meters: UsageMeter[];
	value?: UsageAlertsValue;
	defaultValue?: UsageAlertsValue;
	onChange?: (value: UsageAlertsValue) => void;
	/** Adds a Save and Cancel footer; changes count as unsaved until this resolves. */
	onSave?: (value: UsageAlertsValue) => void | Promise<void>;
	presets?: number[];
	allowCustom?: boolean;
	allowStopAtLimit?: boolean;
	/** Channels offered; pass an empty array to hide the choice. */
	channels?: readonly UsageAlertChannel[];
	formatNumber?: (n: number) => string;
	labels?: Partial<UsageAlertsLabels>;
	className?: string;
};

export function UsageAlerts({
	meters,
	value,
	defaultValue,
	onChange,
	onSave,
	presets = DEFAULT_USAGE_ALERT_PRESETS,
	allowCustom = true,
	allowStopAtLimit = true,
	channels = DEFAULT_USAGE_ALERT_CHANNELS,
	formatNumber = defaultFormatNumber,
	labels,
	className,
}: UsageAlertsProps) {
	const copy = { ...defaultUsageAlertsLabels, ...labels };
	const headingId = useId();
	const descriptionId = useId();
	const channelsId = useId();
	const noChannelId = useId();
	const [uncontrolled, setUncontrolled] = useState(
		defaultValue ?? value ?? EMPTY_USAGE_ALERTS_VALUE,
	);
	const current = value ?? uncontrolled;
	const [baseline, setBaseline] = useState(current);
	const [saveSnapshot, sendSave] = useMachineActor(
		usageAlertsSaveMachine,
		() => undefined,
		({ value: saved, savedFrom }) => {
			setBaseline((prev) => (prev === savedFrom ? saved : prev));
		},
	);
	const [invalid, setInvalid] = useState<ReadonlySet<string>>(new Set());
	const [resetKey, setResetKey] = useState(0);
	const [valueSync, setValueSync] = useState(() =>
		startUsageAlertsValueSync(value),
	);
	const valueChange = receiveUsageAlertsValue(valueSync, value);
	if (valueChange) {
		setValueSync(valueChange.sync);
		if (valueChange.resetTo) {
			setBaseline(valueChange.resetTo);
			setInvalid(new Set());
			setResetKey((key) => key + 1);
		}
	}

	useEffect(() => {
		if (resetKey) sendSave({ type: "CANCEL" });
	}, [resetKey, sendSave]);

	const limited = limitedUsageMeters(meters);
	const activeErrors = activeUsageAlertErrors(invalid, limited, allowCustom);
	if (!valueChange?.resetTo && activeErrors !== invalid)
		setInvalid(activeErrors);
	const { visibleChannels, missingChannel, dirty, status, canSave } =
		usageAlertsFormState({
			current,
			baseline,
			channels,
			labels: copy,
			hasMeters: limited.length > 0,
			hasSave: !!onSave,
			invalid: invalid.size > 0,
			status: saveSnapshot.value,
		});

	const commit = (change: UsageAlertsValue) => {
		const next = withoutEmptyUsageAlertRules(change);
		if (value === undefined) setUncontrolled(next);
		setValueSync((sync) => emitUsageAlertsValue(sync, next));
		onChange?.(next);
		sendSave({ type: "EDIT" });
	};

	const updateRule = (id: string, patch: Partial<UsageAlertRule>) => {
		const rule = usageAlertRuleFor(current, id);
		commit({
			...current,
			rules: { ...current.rules, [id]: { ...rule, ...patch } },
		});
	};

	const toggleChannel = (channel: UsageAlertChannel) => {
		commit({
			...current,
			channels: toggleUsageAlertChannel(current.channels, channel),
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

	const save = () => {
		if (!onSave || !canSave) return;
		sendSave({
			type: "SAVE",
			value: withoutEmptyUsageAlertRules(current),
			savedFrom: baseline,
			save: onSave,
		});
	};

	const cancel = () => {
		sendSave({ type: "CANCEL" });
		setInvalid(new Set());
		setResetKey((key) => key + 1);
		commit(baseline);
	};

	const statusText = usageAlertsStatusText(status, dirty, copy);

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
				{visibleChannels.length > 0 ? (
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
							aria-describedby={missingChannel ? noChannelId : undefined}
							className="senly-usage-alerts__chips"
						>
							{visibleChannels.map(({ channel, label, pressed }) => (
								<Chip
									key={channel}
									pressed={pressed}
									title={label}
									onToggle={() => toggleChannel(channel)}
								>
									{label}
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
							key={`${meter.id}:${resetKey}:${allowCustom}`}
							meter={meter}
							rule={usageAlertRuleFor(current, meter.id)}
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
							disabled={!canSave}
							aria-describedby={missingChannel ? noChannelId : undefined}
							focusableWhenDisabled
							pending={status === "saving"}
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
	title,
	onToggle,
	tone,
	reached,
	reachedLabel,
	children,
}: {
	pressed: boolean;
	title?: string;
	onToggle: () => void;
	tone?: UsageTone;
	reached?: boolean;
	reachedLabel?: string;
	children: ReactNode;
}) {
	return (
		<Toggle
			size="sm"
			pressed={pressed}
			title={title}
			className="senly-usage-alerts__chip"
			data-tone={reached ? tone : undefined}
			onPressedChange={onToggle}
		>
			<CheckIcon />
			<span>{children}</span>
			{reached ? (
				<>
					<span aria-hidden="true" className="senly-usage-alerts__dot" />
					<span className="senly-usage-alerts__sr-only">, {reachedLabel}</span>
				</>
			) : null}
		</Toggle>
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
	meter: UsageAlertMeter;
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
	const view = usageAlertMeterView(meter, formatNumber, copy);
	const { percent, tone, limit, used } = view;
	const customText = draft ?? (rule.custom === null ? "" : String(rule.custom));
	const draftInvalid =
		draft !== null && parseUsageAlertCustom(draft) === undefined;
	const customReached = usageAlertThresholdReached(percent, rule.custom);

	const togglePreset = (preset: number) => {
		onChange({
			thresholds: toggleUsageAlertThreshold(rule.thresholds, preset),
		});
	};

	const editCustom = (event: ChangeEvent<HTMLInputElement>) => {
		const next = event.target.value;
		const parsed = parseUsageAlertCustom(next);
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
					aria-valuenow={view.valueNow}
					aria-valuetext={view.valueText}
					className="senly-usage-alerts__track"
				>
					<div
						className="senly-usage-alerts__indicator"
						style={{ width: view.width }}
					/>
				</div>
				<span className="senly-usage-alerts__percent">{view.usedLabel}</span>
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
							tone={usageAlertThresholdTone(preset)}
							reached={usageAlertThresholdReached(percent, preset)}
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
								customReached
									? usageAlertThresholdTone(rule.custom ?? 0)
									: undefined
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
							{usageAlertStopNote(copy, rule.stopAtLimit, limit, meter.unit)}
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
