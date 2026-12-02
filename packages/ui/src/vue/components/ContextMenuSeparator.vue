<script setup lang="ts">
import type { ContextMenuSeparatorProps } from "reka-ui";
import { ContextMenuSeparator, useForwardProps } from "reka-ui";

const props = defineProps<ContextMenuSeparatorProps>();
const forwarded = useForwardProps(props);
</script>

<template>
	<ContextMenuSeparator
		v-bind="forwarded"
		data-slot="context-menu-separator"
		class="senly-menu__separator"
	/>
</template>
