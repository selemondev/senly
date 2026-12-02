<script setup lang="ts">
import type {
	MenubarItemEmits,
	MenubarItemProps as RekaMenubarItemProps,
} from "reka-ui";
import { MenubarItem, useForwardPropsEmits } from "reka-ui";

export interface MenubarItemProps extends RekaMenubarItemProps {
	variant?: "default" | "destructive";
}

const { variant = "default", ...props } = defineProps<MenubarItemProps>();
const emits = defineEmits<MenubarItemEmits>();
const forwarded = useForwardPropsEmits(() => props, emits);
</script>

<template>
	<MenubarItem
		v-bind="forwarded"
		data-slot="menubar-item"
		:data-variant="variant"
		:class="[
			'senly-menu__item',
			variant === 'destructive' ? 'senly-menu__item--destructive' : undefined,
		]"
	>
		<slot />
	</MenubarItem>
</template>
