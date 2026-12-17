<script setup lang="ts">
import type { MenubarGroupProps } from "reka-ui";
import { MenubarGroup, useForwardProps } from "reka-ui";

const props = defineProps<MenubarGroupProps>();
const forwarded = useForwardProps(props);
</script>

<template>
	<MenubarGroup v-bind="forwarded" data-slot="menubar-group">
		<slot />
	</MenubarGroup>
</template>
