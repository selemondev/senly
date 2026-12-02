<script setup lang="ts">
import type { ChartLegendContentProps } from "./ChartLegendContent.vue";
import ChartLegendContent from "./ChartLegendContent.vue";

export type ChartLegendProps = ChartLegendContentProps;

const props = defineProps<ChartLegendProps>();
</script>

<template>
	<slot v-bind="props">
		<ChartLegendContent v-bind="props" />
	</slot>
</template>
