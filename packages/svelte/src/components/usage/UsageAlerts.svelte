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
		/** Meters without a positive limit are left out: thresholds need a limit to measure against. */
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
		EMPTY_USAGE_ALERTS_VALUE,
		formatNumber as defaultFormatNumber,
		limitedUsageMeters,
		serializeUsageAlerts,
		toggleUsageAlertChannel,
		type UsageAlertsSaveStatus,
		usageAlertsStatusText,
		withoutEmptyUsageAlertRules,
	} from "@senly/billing-core";
	import { untrack } from "svelte";

	import Button from "../../ui/button.svelte";
	import { cn } from "../../ui/cn.js";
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
	let status = $state<UsageAlertsSaveStatus>("idle");
	let invalid = $state.raw<ReadonlySet<string>>(new Set());
	// Cancel remounts the rows so a half-typed custom value is dropped too.
	let resetKey = $state(0);
	let saveRun = 0;
	const valueKey = $derived(value && serializeUsageAlerts(value));
	let syncedKey = untrack(() => valueKey);
	let emittedKey: string | undefined;

	// A value the host loads or replaces becomes the clean state; the echo of a change made here does not.
	$effect.pre(() => {
		const key = valueKey;
		untrack(() => {
			if (value === undefined || key === syncedKey) return;
			syncedKey = key;
			if (key !== emittedKey) {
				baseline = value;
				invalid = new Set();
				resetKey += 1;
			}
		});
	});

	const limited = $derived(limitedUsageMeters(meters));
	const dirty = $derived(serializeUsageAlerts(current) !== serializeUsageAlerts(baseline));
	// With no meter to alert on, the channel choice and its warning are noise.
	const showChannels = $derived(channels.length > 0 && limited.length > 0);
	const missingChannel = $derived(showChannels && current.channels.length === 0);
	const canSave = $derived(dirty && status !== "saving" && !missingChannel && invalid.size === 0);
	const statusText = $derived(usageAlertsStatusText(status, dirty, copy));

	// Writing the bindable keeps a bound host in sync; the emitted key stops that echo from resetting the clean state.
	function commit(change: UsageAlertsValue) {
		const next = withoutEmptyUsageAlertRules(change);
		emittedKey = serializeUsageAlerts(next);
		uncontrolled = next;
		value = next;
		onChange?.(next);
		if (status === "saved" || status === "error") status = "idle";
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

	async function save() {
		if (!onSave || !canSave) return;
		const run = ++saveRun;
		const snapshot = withoutEmptyUsageAlertRules(current);
		const savedFrom = baseline;
		status = "saving";
		try {
			await onSave(snapshot);
			if (run !== saveRun) return;
			// A value the host replaced while saving is already the clean state.
			if (baseline === savedFrom) baseline = snapshot;
			status = "saved";
		} catch {
			if (run !== saveRun) return;
			status = "error";
		}
	}

	function cancel() {
		saveRun++;
		invalid = new Set();
		resetKey += 1;
		commit(baseline);
		status = "idle";
	}
</script>

<!-- Tags close against the next one so no whitespace text lands between them, matching React's textContent. -->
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
					>{#each channels as channel (channel)}<Chip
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
				><!-- Focus stays on Save through saving and saved, so it is not dropped to the page. --><Button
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
