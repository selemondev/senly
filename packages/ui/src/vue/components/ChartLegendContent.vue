<script setup lang="ts">
import type { ChartLegendPayloadItem } from "./chart";

export interface ChartLegendContentProps {
	payload?: ChartLegendPayloadItem[];
}

defineProps<ChartLegendContentProps>();
</script>

<template>
	<div v-if="payload && payload.length > 0" class="senly-chart__legend">
		<div
			v-for="(item, index) in payload"
			:key="item.dataKey ?? index"
			class="senly-chart__legend-item"
		>
			<span
				class="senly-chart__legend-swatch"
				:style="{ background: item.color }"
			/>{{ item.value }}
		</div>
	</div>
</template>
