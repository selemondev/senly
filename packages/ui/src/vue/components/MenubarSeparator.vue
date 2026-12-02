<script setup lang="ts">
import type { MenubarSeparatorProps } from "reka-ui";
import { MenubarSeparator, useForwardProps } from "reka-ui";

const props = defineProps<MenubarSeparatorProps>();
const forwarded = useForwardProps(props);
</script>

<template>
	<MenubarSeparator
		v-bind="forwarded"
		data-slot="menubar-separator"
		class="senly-menu__separator"
	/>
</template>
