<script lang="ts">
	import type { PricingInterval, PricingPlan } from "../../src/components/usage/PricingTable.svelte";
	import PricingTable from "../../src/components/usage/PricingTable.svelte";

	let {
		plans,
		interval = $bindable("monthly"),
		onIntervalChange,
		onSelect,
	}: {
		plans: PricingPlan[];
		interval?: PricingInterval;
		onIntervalChange?: (interval: PricingInterval) => void;
		onSelect: (planId: string, interval: PricingInterval) => void;
	} = $props();
</script>

<PricingTable {plans} bind:interval {onIntervalChange} {onSelect} />
<output data-testid="interval">{interval}</output>
