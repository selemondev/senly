<script setup lang="ts">
import type {
	DropdownMenuItemEmits,
	DropdownMenuItemProps as RekaDropdownMenuItemProps,
} from "reka-ui";
import { DropdownMenuItem, useForwardPropsEmits } from "reka-ui";

export interface DropdownMenuItemProps extends RekaDropdownMenuItemProps {
	variant?: "default" | "destructive";
}

const { variant = "default", ...props } = defineProps<DropdownMenuItemProps>();
const emits = defineEmits<DropdownMenuItemEmits>();
const forwarded = useForwardPropsEmits(() => props, emits);
</script>

<template>
	<DropdownMenuItem
		v-bind="forwarded"
		data-slot="dropdown-menu-item"
		:data-variant="variant"
		:class="[
			'senly-menu__item',
			variant === 'destructive' ? 'senly-menu__item--destructive' : undefined,
		]"
	>
		<slot />
	</DropdownMenuItem>
</template>
