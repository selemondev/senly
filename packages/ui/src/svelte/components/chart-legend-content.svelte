<script lang="ts" module>
	export interface ChartLegendItem {
		value?: string;
		color?: string;
		dataKey?: string | number;
	}
</script>

<script lang="ts">
	import type { ClassValue } from "clsx";

	import { cn } from "./cn.js";

	interface Props {
		payload?: ChartLegendItem[];
		class?: ClassValue;
	}

	let { payload = [], class: className }: Props = $props();
</script>

{#if payload.length > 0}
	<div class={cn("senly-chart__legend", className)}>
		{#each payload as item, index (item.dataKey ?? index)}
			<div class="senly-chart__legend-item">
				<span class="senly-chart__legend-swatch" style:background={item.color}
				></span>{item.value ?? ""}
			</div>
		{/each}
	</div>
{/if}
