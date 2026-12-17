<script setup lang="ts">
import type { TooltipTriggerProps } from "reka-ui";
import {
	injectTooltipRootContext,
	TooltipTrigger,
	useForwardProps,
} from "reka-ui";

export type { TooltipTriggerProps };

const props = defineProps<TooltipTriggerProps>();
const forwarded = useForwardProps(props);
const root = injectTooltipRootContext();
</script>

<template>
	<TooltipTrigger
		v-bind="forwarded"
		data-slot="tooltip-trigger"
		:data-popup-open="root.open.value ? '' : undefined"
	>
		<slot />
	</TooltipTrigger>
</template>
