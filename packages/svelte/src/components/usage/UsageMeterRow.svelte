<script lang="ts">
	import { formatNumber as defaultFormatNumber, meterView, type UsageMeter } from "@senly/billing-core";

	import AnimatedNumber from "../portal/AnimatedNumber.svelte";

	let {
		meter,
		formatNumber,
		showReset,
	}: {
		meter: UsageMeter;
		formatNumber: (n: number) => string;
		showReset: boolean;
	} = $props();

	const labelId = $props.id();
	const view = $derived(meterView(meter, formatNumber));
</script>

{#snippet usedNode()}<!-- A custom formatter can return any string, so only the default format rolls. -->{#if formatNumber === defaultFormatNumber}<AnimatedNumber
			value={meter.used}
		/>{:else}{view.used}{/if}{/snippet}

<!-- Markup is written without whitespace between tags so textContent matches the React output. -->
<li class="senly-usage-meters__item" data-tone={view.tone}
	><div class="senly-usage-meters__row"
		><span id={labelId} class="senly-usage-meters__name">{meter.name}</span
		><span class="senly-usage-meters__value"
			>{#if view.limit === undefined}<span class="senly-usage-meters__used">{@render usedNode()}</span
				>{" "}{meter.unit}{:else}<span class="senly-usage-meters__used">{@render usedNode()}</span
				><span class="senly-usage-meters__limit">{" / "}{view.limit} {meter.unit}</span
				>{/if}</span
		></div
	>{#if view.ratio !== null && meter.limit !== undefined}<div
			role="progressbar"
			aria-labelledby={labelId}
			aria-valuemin={0}
			aria-valuemax={meter.limit}
			aria-valuenow={Math.min(meter.used, meter.limit)}
			aria-valuetext={view.valueText}
			class="senly-usage-meters__track"
		><div class="senly-usage-meters__indicator" style:width={view.width}></div></div
		>{/if}<div class="senly-usage-meters__meta"
		>{#if view.status}<span class="senly-usage-meters__status">{view.status}</span
			>{/if}{#if showReset && meter.resetsOn}<span class="senly-usage-meters__reset"
				>Resets {meter.resetsOn}</span
			>{/if}</div
	></li
>
