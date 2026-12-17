<script setup lang="ts">
import type { ContextMenuTriggerProps } from "reka-ui";
import {
	ContextMenuTrigger,
	injectContextMenuRootContext,
	useForwardProps,
} from "reka-ui";

const props = withDefaults(defineProps<ContextMenuTriggerProps>(), {
	as: "div",
	asChild: false,
	disabled: false,
});
const forwarded = useForwardProps(props);
const root = injectContextMenuRootContext();
</script>

<template>
	<ContextMenuTrigger
		v-bind="forwarded"
		data-slot="context-menu-trigger"
		:data-popup-open="root.open.value ? '' : undefined"
	>
		<slot />
	</ContextMenuTrigger>
</template>
