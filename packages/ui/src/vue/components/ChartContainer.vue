<script setup lang="ts">
import { computed } from "vue";

import type { ChartConfig } from "./chart";

export interface ChartContainerProps {
	config: ChartConfig;
}

const props = defineProps<ChartContainerProps>();

const colorVars = computed(() => {
	const vars: Record<string, string> = {};
	for (const [key, series] of Object.entries(props.config)) {
		if (series.color) vars[`--color-${key}`] = series.color;
	}
	return vars;
});
</script>

<template>
	<div data-slot="chart" class="senly-chart" :style="colorVars">
		<slot />
	</div>
</template>
