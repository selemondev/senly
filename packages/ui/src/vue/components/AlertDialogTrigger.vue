<script setup lang="ts">
import type { DialogTriggerProps } from "reka-ui";
import {
	DialogTrigger,
	injectDialogRootContext,
	useForwardProps,
} from "reka-ui";

const props = defineProps<DialogTriggerProps>();
const forwarded = useForwardProps(props);
const root = injectDialogRootContext();
</script>

<template>
	<DialogTrigger
		v-bind="forwarded"
		data-slot="alert-dialog-trigger"
		:data-popup-open="root.open.value ? '' : undefined"
	>
		<slot />
	</DialogTrigger>
</template>
