<script setup lang="ts">
import type { DialogDescriptionProps } from "reka-ui";
import { DialogDescription, useForwardProps } from "reka-ui";

const props = defineProps<DialogDescriptionProps>();
const forwarded = useForwardProps(props);
</script>

<template>
	<DialogDescription
		v-bind="forwarded"
		data-slot="alert-dialog-description"
		class="senly-dialog__description"
	>
		<slot />
	</DialogDescription>
</template>
