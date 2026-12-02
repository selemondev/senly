<script lang="ts">
	import type { ClassValue } from "clsx";

	import { cn } from "./cn.js";
	import type { ChartTooltipItem } from "./types.js";

	interface Props {
		active?: boolean;
		label?: string;
		payload?: ChartTooltipItem[];
		class?: ClassValue;
	}

	let { active = false, label, payload = [], class: className }: Props =
		$props();
</script>

{#if active && payload.length > 0}
	<div class={cn("senly-chart__tooltip", className)}>
		{#if label != null}
			<div class="senly-chart__tooltip-label">{label}</div>
		{/if}
		<div class="senly-chart__tooltip-items">
			{#each payload as item, index (item.dataKey ?? index)}
				<div class="senly-chart__tooltip-item">
					<span
						class="senly-chart__tooltip-swatch"
						style:background={item.color}
					></span>
					<span class="senly-chart__tooltip-name">{item.name}</span>
					<span class="senly-chart__tooltip-value">{item.value}</span>
				</div>
			{/each}
		</div>
	</div>
{/if}
