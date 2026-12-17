<script setup lang="ts">
import type { DropdownMenuSeparatorProps } from "reka-ui";
import { DropdownMenuSeparator, useForwardProps } from "reka-ui";

const props = defineProps<DropdownMenuSeparatorProps>();
const forwarded = useForwardProps(props);
</script>

<template>
	<DropdownMenuSeparator
		v-bind="forwarded"
		data-slot="dropdown-menu-separator"
		class="senly-menu__separator"
	/>
</template>
