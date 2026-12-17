<script setup lang="ts">
import type { DropdownMenuTriggerProps } from "reka-ui";
import {
	DropdownMenuTrigger,
	injectDropdownMenuRootContext,
	useForwardProps,
} from "reka-ui";

const props = defineProps<DropdownMenuTriggerProps>();
const forwarded = useForwardProps(props);
const root = injectDropdownMenuRootContext();
</script>

<template>
	<DropdownMenuTrigger
		v-bind="forwarded"
		data-slot="dropdown-menu-trigger"
		:data-popup-open="root.open.value ? '' : undefined"
	>
		<slot />
	</DropdownMenuTrigger>
</template>
