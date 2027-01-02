<script lang="ts" module>
	import type {
		UsageAlertChannel,
		UsageAlertRule,
		UsageAlertsLabels,
		UsageAlertsValue,
		UsageMeter,
	} from "@senly/billing-core";

	export type { UsageAlertChannel, UsageAlertRule, UsageAlertsLabels, UsageAlertsValue };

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
		class?: string;
	};
</script>

<script lang="ts">
	import {
		activeUsageAlertErrors,
		DEFAULT_USAGE_ALERT_CHANNELS,
		DEFAULT_USAGE_ALERT_PRESETS,
		defaultUsageAlertsLabels,
		emitUsageAlertsValue,
		EMPTY_USAGE_ALERTS_VALUE,
		formatNumber as defaultFormatNumber,
		limitedUsageMeters,
		receiveUsageAlertsValue,
		startUsageAlertsValueSync,
		toggleUsageAlertChannel,
		usageAlertRuleFor,
		usageAlertsFormState,
		usageAlertsSaveMachine,
		usageAlertsStatusText,
		withoutEmptyUsageAlertRules,
	} from "@senly/billing-core";
	import { untrack } from "svelte";

	import { useMachineActor } from "../../internal/machine-actor.svelte.js";
	import { Button } from "@senly/ui/svelte/button";
	import { cn } from "@senly/ui/svelte";
	import Chip from "./UsageAlertsChip.svelte";
	import AlertRow from "./UsageAlertsRow.svelte";

	let {
		meters,
		value = $bindable(),
		defaultValue,
		onChange,
		onSave,
		presets = DEFAULT_USAGE_ALERT_PRESETS,
		allowCustom = true,
		allowStopAtLimit = true,
		channels = DEFAULT_USAGE_ALERT_CHANNELS,
		formatNumber = defaultFormatNumber,
		labels,
		class: className,
	}: UsageAlertsProps = $props();

	const uid = $props.id();
	const headingId = `${uid}-heading`;
	const descriptionId = `${uid}-description`;
	const channelsId = `${uid}-channels`;
	const noChannelId = `${uid}-no-channel`;

	const copy = $derived({ ...defaultUsageAlertsLabels, ...labels });

	let uncontrolled = $state.raw(untrack(() => defaultValue ?? value ?? EMPTY_USAGE_ALERTS_VALUE));
	const current = $derived(value ?? uncontrolled);
	let baseline = $state.raw(untrack(() => current));
	const saveActor = useMachineActor(
		usageAlertsSaveMachine,
		undefined,
		({ value: saved, savedFrom }) => {
			if (baseline === savedFrom) baseline = saved;
		},
	);
	let invalid = $state.raw<ReadonlySet<string>>(new Set());
	let resetKey = $state(0);
	let valueSync = startUsageAlertsValueSync(untrack(() => value));

	$effect.pre(() => {
		const change = receiveUsageAlertsValue(valueSync, value);
		if (!change) return;
		valueSync = change.sync;
		const resetTo = change.resetTo;
		if (!resetTo) return;
		untrack(() => {
			saveActor.send({ type: "CANCEL" });
			baseline = resetTo;
			invalid = new Set();
			resetKey += 1;
		});
	});

	const limited = $derived(limitedUsageMeters(meters));
	$effect.pre(() => {
		const active = activeUsageAlertErrors(invalid, limited, allowCustom);
		if (active !== invalid) invalid = active;
	});
	const { visibleChannels, missingChannel, dirty, status, canSave } = $derived(
		usageAlertsFormState({
			current,
			baseline,
			channels,
			labels: copy,
			hasMeters: limited.length > 0,
			hasSave: !!onSave,
			invalid: invalid.size > 0,
			status: saveActor.snapshot.value,
		}),
	);
	const statusText = $derived(usageAlertsStatusText(status, dirty, copy));

	function commit(change: UsageAlertsValue) {
		const next = withoutEmptyUsageAlertRules(change);
		valueSync = emitUsageAlertsValue(valueSync, next);
		if (value === undefined) uncontrolled = next;
		value = next;
		onChange?.(next);
		saveActor.send({ type: "EDIT" });
	}

	function updateRule(id: string, patch: Partial<UsageAlertRule>) {
		const rule = usageAlertRuleFor(current, id);
		commit({ ...current, rules: { ...current.rules, [id]: { ...rule, ...patch } } });
	}

	function toggleChannel(channel: UsageAlertChannel) {
		commit({ ...current, channels: toggleUsageAlertChannel(current.channels, channel) });
	}

	function setMeterInvalid(id: string, isInvalid: boolean) {
		if (invalid.has(id) === isInvalid) return;
		const next = new Set(invalid);
		if (isInvalid) next.add(id);
		else next.delete(id);
		invalid = next;
	}

	function save() {
		if (!onSave || !canSave) return;
		saveActor.send({
			type: "SAVE",
			value: withoutEmptyUsageAlertRules(current),
			savedFrom: baseline,
			save: onSave,
		});
	}

	function cancel() {
		saveActor.send({ type: "CANCEL" });
		invalid = new Set();
		resetKey += 1;
		commit(baseline);
	}
</script>

<section
	aria-labelledby={headingId}
	aria-describedby={descriptionId}
	class={cn("senly-usage-alerts", className)}
	><header class="senly-usage-alerts__header"
		><div class="senly-usage-alerts__heading"
			><h2 id={headingId} class="senly-usage-alerts__title">{copy.title}</h2
			><p id={descriptionId} class="senly-usage-alerts__description">{copy.description}</p></div
		>{#if visibleChannels.length > 0}<div class="senly-usage-alerts__channels"
				><span id={channelsId} class="senly-usage-alerts__channels-label">{copy.channels}</span
				><div
					role="group"
					aria-labelledby={channelsId}
					aria-describedby={missingChannel ? noChannelId : undefined}
					class="senly-usage-alerts__chips"
					>{#each visibleChannels as { channel, label, pressed } (channel)}<Chip
							{pressed}
							title={label}
							onToggle={() => toggleChannel(channel)}>{label}</Chip
						>{/each}</div
				>{#if missingChannel}<p id={noChannelId} role="status" class="senly-usage-alerts__warning">
						{copy.noChannel}
					</p>{/if}</div
			>{/if}</header
	>{#if limited.length === 0}<p class="senly-usage-alerts__empty">{copy.empty}</p>{:else}<ul
			class="senly-usage-alerts__list"
			>{#each limited as meter (`${meter.id}:${resetKey}:${allowCustom}`)}<AlertRow
					{meter}
					rule={usageAlertRuleFor(current, meter.id)}
					{presets}
					{allowCustom}
					{allowStopAtLimit}
					{formatNumber}
					{copy}
					onChange={(patch) => updateRule(meter.id, patch)}
					onInvalidChange={(isInvalid) => setMeterInvalid(meter.id, isInvalid)}
				/>{/each}</ul
		>{/if}{#if onSave}<footer class="senly-usage-alerts__footer" data-status={status}
			><p
				role="status"
				aria-live="polite"
				class="senly-usage-alerts__status"
				data-dirty={dirty ? "" : undefined}
			>
				{statusText}
			</p><div class="senly-usage-alerts__actions"
				><Button
					size="sm"
					variant="ghost"
					disabled={!dirty || status === "saving"}
					focusableWhenDisabled
					onclick={cancel}>{copy.cancel}</Button
				><Button
					size="sm"
					disabled={!canSave}
					aria-describedby={missingChannel ? noChannelId : undefined}
					focusableWhenDisabled
					pending={status === "saving"}
					onclick={save}>{copy.save}</Button
				></div
			></footer
		>{/if}</section
>
