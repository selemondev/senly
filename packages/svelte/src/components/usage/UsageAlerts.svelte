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
		/** Channels offered, `["email"]` by default; Senly does not send `sms`. A saved channel stays visible until it is turned off and saved. Pass an empty array to hide the choice. */
		channels?: UsageAlertChannel[];
		formatNumber?: (n: number) => string;
		labels?: Partial<UsageAlertsLabels>;
		class?: string;
	};
</script>

<script lang="ts">
	import {
		DEFAULT_USAGE_ALERT_CHANNELS,
		DEFAULT_USAGE_ALERT_PRESETS,
		defaultUsageAlertsLabels,
		EMPTY_USAGE_ALERT_RULE,
		emitUsageAlertsValue,
		EMPTY_USAGE_ALERTS_VALUE,
		formatNumber as defaultFormatNumber,
		limitedUsageMeters,
		receiveUsageAlertsValue,
		serializeUsageAlerts,
		startUsageAlertsValueSync,
		toggleUsageAlertChannel,
		usageAlertsSaveMachine,
		usageAlertsStatusText,
		visibleUsageAlertChannels,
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
	const status = $derived(saveActor.snapshot.value);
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
			baseline = resetTo;
			invalid = new Set();
			resetKey += 1;
		});
	});

	const limited = $derived(limitedUsageMeters(meters));
	const dirty = $derived(serializeUsageAlerts(current) !== serializeUsageAlerts(baseline));
	const showChannels = $derived(channels.length > 0 && limited.length > 0);
	const visibleChannels = $derived(visibleUsageAlertChannels(channels, baseline, current));
	const missingChannel = $derived(showChannels && current.channels.length === 0);
	const canSave = $derived(dirty && status !== "saving" && !missingChannel && invalid.size === 0);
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
		const rule = current.rules[id] ?? EMPTY_USAGE_ALERT_RULE;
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
		>{#if showChannels}<div class="senly-usage-alerts__channels"
				><span id={channelsId} class="senly-usage-alerts__channels-label">{copy.channels}</span
				><div role="group" aria-labelledby={channelsId} class="senly-usage-alerts__chips"
					>{#each visibleChannels as channel (channel)}<Chip
							pressed={current.channels.includes(channel)}
							onToggle={() => toggleChannel(channel)}>{copy[channel]}</Chip
						>{/each}</div
				>{#if missingChannel}<p id={noChannelId} role="status" class="senly-usage-alerts__warning">
						{copy.noChannel}
					</p>{/if}</div
			>{/if}</header
	>{#if limited.length === 0}<p class="senly-usage-alerts__empty">{copy.empty}</p>{:else}<ul
			class="senly-usage-alerts__list"
			>{#each limited as meter (`${meter.id}:${resetKey}`)}<AlertRow
					{meter}
					rule={current.rules[meter.id] ?? EMPTY_USAGE_ALERT_RULE}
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
					aria-busy={status === "saving" ? "true" : undefined}
					onclick={save}>{copy.save}</Button
				></div
			></footer
		>{/if}</section
>
