<script setup lang="ts">
import type { PopoverTriggerProps } from "reka-ui";
import {
	injectPopoverRootContext,
	PopoverTrigger,
	useForwardProps,
} from "reka-ui";

const props = defineProps<PopoverTriggerProps>();
const forwarded = useForwardProps(props);
const root = injectPopoverRootContext();
</script>

<template>
	<PopoverTrigger
		v-bind="forwarded"
		data-slot="popover-trigger"
		:data-popup-open="root.open.value ? '' : undefined"
	>
		<slot />
	</PopoverTrigger>
</template>
