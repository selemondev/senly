<script setup lang="ts">
import type { ContextMenuGroupProps } from "reka-ui";
import { ContextMenuGroup, useForwardProps } from "reka-ui";

const props = defineProps<ContextMenuGroupProps>();
const forwarded = useForwardProps(props);
</script>

<template>
	<ContextMenuGroup v-bind="forwarded" data-slot="context-menu-group">
		<slot />
	</ContextMenuGroup>
</template>
