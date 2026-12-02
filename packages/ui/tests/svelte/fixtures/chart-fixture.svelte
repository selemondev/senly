<script lang="ts">
	import ChartContainer from "../../../src/svelte/components/chart-container.svelte";
	import ChartTooltip from "../../../src/svelte/components/chart-tooltip.svelte";
	import ChartTooltipContent from "../../../src/svelte/components/chart-tooltip-content.svelte";

	let { x, y }: { x: number; y: number } = $props();

	const bounds = { width: 300, height: 200 };
</script>

<ChartContainer
	config={{ calls: { label: "Calls", color: "red" }, bytes: { label: "Bytes" } }}
	style="height: 200px"
	role="img"
	aria-label="Usage"
>
	{#snippet children()}
		<ChartTooltip active {x} {y} {bounds}>
			<ChartTooltipContent
				active
				label="Mon"
				payload={[{ name: "Calls", value: 5, color: "red", dataKey: "calls" }]}
			/>
		</ChartTooltip>
	{/snippet}
</ChartContainer>
