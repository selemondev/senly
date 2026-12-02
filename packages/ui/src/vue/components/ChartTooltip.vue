<script setup lang="ts">
import type { ChartTooltipContentProps } from "./ChartTooltipContent.vue";
import ChartTooltipContent from "./ChartTooltipContent.vue";

export type ChartTooltipProps = ChartTooltipContentProps;

const props = defineProps<ChartTooltipProps>();
</script>

<template>
	<slot v-bind="props">
		<ChartTooltipContent v-bind="props" />
	</slot>
</template>
