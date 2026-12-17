<script lang="ts">
	import ChartContainer from "../../../src/svelte/components/chart-container.svelte";
	import ChartLegend from "../../../src/svelte/components/chart-legend.svelte";
	import ChartLegendContent from "../../../src/svelte/components/chart-legend-content.svelte";

	let { verticalAlign = "bottom" }: { verticalAlign?: "top" | "bottom" } = $props();
</script>

<ChartContainer config={{ calls: { label: "Calls", color: "red" } }} style="height: 200px">
	{#snippet children()}
		<ChartLegend {verticalAlign}>
			<ChartLegendContent
				payload={[
					{ value: "Calls", color: "red", dataKey: "calls" },
					{ value: "Bytes", color: "blue", dataKey: "bytes" },
				]}
			/>
		</ChartLegend>
	{/snippet}
</ChartContainer>
