<script setup lang="ts">
import type { DialogDescriptionProps } from "reka-ui";
import { DialogDescription, useForwardProps } from "reka-ui";

const props = defineProps<DialogDescriptionProps>();
const forwarded = useForwardProps(props);
</script>

<template>
	<DialogDescription
		v-bind="forwarded"
		data-slot="drawer-description"
		class="senly-drawer__description"
	>
		<slot />
	</DialogDescription>
</template>
