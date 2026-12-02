<script setup lang="ts">
import type { ChartTooltipPayloadItem } from "./chart";

export interface ChartTooltipContentProps {
	active?: boolean;
	label?: string | number;
	payload?: ChartTooltipPayloadItem[];
}

defineProps<ChartTooltipContentProps>();
</script>

<template>
	<div
		v-if="active && payload && payload.length > 0"
		class="senly-chart__tooltip"
	>
		<div v-if="label != null" class="senly-chart__tooltip-label">
			{{ label }}
		</div>
		<div class="senly-chart__tooltip-items">
			<div
				v-for="(item, index) in payload"
				:key="item.dataKey ?? index"
				class="senly-chart__tooltip-item"
			>
				<span
					class="senly-chart__tooltip-swatch"
					:style="{ background: item.color }"
				/>
				<span class="senly-chart__tooltip-name">{{ item.name }}</span>
				<span class="senly-chart__tooltip-value">{{ item.value }}</span>
			</div>
		</div>
	</div>
</template>
