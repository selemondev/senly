<script lang="ts">
	import UsageChart from "../../src/components/usage/UsageChart.svelte";

	let { onRangeChange }: { onRangeChange?: (value: string) => void } = $props();

	let range = $state("30d");
</script>

<UsageChart
	title="Calls"
	data={[{ date: "Mon", calls: 1 }]}
	series={[{ key: "calls", label: "Calls" }]}
	ranges={[
		{ value: "7d", label: "7 days" },
		{ value: "30d", label: "30 days" },
	]}
	bind:range
	{onRangeChange}
/>
<output data-testid="bound-range">{range}</output>
<button type="button" onclick={() => (range = "7d")}>Reset to week</button>
