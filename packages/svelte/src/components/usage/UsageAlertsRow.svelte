<script lang="ts">
	import {
		fill,
		parseUsageAlertCustom,
		toggleUsageAlertThreshold,
		type UsageAlertMeter,
		usageAlertMeterView,
		type UsageAlertRule,
		type UsageAlertsLabels,
		usageAlertStopNote,
		usageAlertThresholdReached,
		usageAlertThresholdTone,
	} from "@senly/billing-core";

	import Switch from "../../ui/switch.svelte";
	import Chip from "./UsageAlertsChip.svelte";

	type Props = {
		meter: UsageAlertMeter;
		rule: UsageAlertRule;
		presets: number[];
		allowCustom: boolean;
		allowStopAtLimit: boolean;
		formatNumber: (n: number) => string;
		copy: UsageAlertsLabels;
		onChange: (patch: Partial<UsageAlertRule>) => void;
		onInvalidChange: (invalid: boolean) => void;
	};

	let {
		meter,
		rule,
		presets,
		allowCustom,
		allowStopAtLimit,
		formatNumber,
		copy,
		onChange,
		onInvalidChange,
	}: Props = $props();

	const uid = $props.id();
	const nameId = `${uid}-name`;
	const customId = `${uid}-custom`;
	const customErrorId = `${uid}-custom-error`;
	const noteId = `${uid}-note`;

	let draft = $state<string | null>(null);
	const view = $derived(usageAlertMeterView(meter, formatNumber, copy));
	const customText = $derived(draft ?? (rule.custom === null ? "" : String(rule.custom)));
	const draftInvalid = $derived(draft !== null && parseUsageAlertCustom(draft) === undefined);
	const customReached = $derived(usageAlertThresholdReached(view.percent, rule.custom));

	function togglePreset(preset: number) {
		onChange({ thresholds: toggleUsageAlertThreshold(rule.thresholds, preset) });
	}

	function editCustom(event: Event & { currentTarget: HTMLInputElement }) {
		const next = event.currentTarget.value;
		const parsed = parseUsageAlertCustom(next);
		draft = next;
		onInvalidChange(parsed === undefined);
		if (parsed !== undefined && parsed !== rule.custom) {
			onChange({ custom: parsed });
		}
	}
</script>

<!-- Tags close against the next one so no whitespace text lands between them, matching React's textContent. -->
<li class="senly-usage-alerts__item" data-tone={view.tone}
	><div class="senly-usage-alerts__meter"
		><div class="senly-usage-alerts__row"
			><span id={nameId} class="senly-usage-alerts__name">{meter.name}</span><span
				class="senly-usage-alerts__value"
				><span class="senly-usage-alerts__used">{view.used}</span> / {view.limit} {meter.unit}</span
			></div
		><div
			role="progressbar"
			aria-labelledby={nameId}
			aria-valuemin={0}
			aria-valuemax={meter.limit}
			aria-valuenow={view.valueNow}
			aria-valuetext={view.valueText}
			class="senly-usage-alerts__track"
			><div class="senly-usage-alerts__indicator" style:width={view.width}></div></div
		><span class="senly-usage-alerts__percent">{view.usedLabel}</span></div
	><div class="senly-usage-alerts__controls"
		><div
			role="group"
			aria-label={fill(copy.thresholds, { meter: meter.name })}
			class="senly-usage-alerts__chips"
			><span aria-hidden="true" class="senly-usage-alerts__lead">{copy.alertAt}</span
			>{#each presets as preset (preset)}<Chip
					pressed={rule.thresholds.includes(preset)}
					onToggle={() => togglePreset(preset)}
					tone={usageAlertThresholdTone(preset)}
					reached={usageAlertThresholdReached(view.percent, preset)}
					reachedLabel={copy.reached}>{preset}%</Chip
				>{/each}{#if allowCustom}<span
					class="senly-usage-alerts__custom"
					data-filled={rule.custom !== null ? "" : undefined}
					data-tone={customReached ? usageAlertThresholdTone(rule.custom ?? 0) : undefined}
					><label for={customId} aria-hidden="true" class="senly-usage-alerts__custom-label"
						>{copy.custom}</label
					><!-- defaultValue keeps the value attribute in step with the typed value, as React does for controlled inputs. --><input
						id={customId}
						type="text"
						inputmode="numeric"
						autocomplete="off"
						maxlength={3}
						placeholder="–"
						aria-label={fill(copy.customName, { meter: meter.name })}
						aria-invalid={draftInvalid ? "true" : undefined}
						aria-describedby={draftInvalid ? customErrorId : undefined}
						class="senly-usage-alerts__custom-input"
						defaultValue={customText}
						value={customText}
						oninput={editCustom}
						onblur={() => {
							if (!draftInvalid) draft = null;
						}}
					/><span aria-hidden="true" class="senly-usage-alerts__suffix">%</span
					>{#if customReached}<span aria-hidden="true" class="senly-usage-alerts__dot"
						></span><span class="senly-usage-alerts__sr-only"
							>{rule.custom}% {copy.reached}</span
						>{/if}</span
				>{/if}</div
		>{#if draftInvalid}<p id={customErrorId} class="senly-usage-alerts__error">
				{copy.customInvalid}
			</p>{/if}{#if allowStopAtLimit}<div class="senly-usage-alerts__cap"
				><label class="senly-usage-alerts__cap-label"
					><Switch
						checked={rule.stopAtLimit}
						onCheckedChange={(checked) => onChange({ stopAtLimit: checked })}
						aria-describedby={noteId}
					/>{copy.stopAtLimit}</label
				><p id={noteId} class="senly-usage-alerts__note">
					{usageAlertStopNote(copy, rule.stopAtLimit, view.limit, meter.unit)}
				</p></div
			>{/if}</div
	></li
>
