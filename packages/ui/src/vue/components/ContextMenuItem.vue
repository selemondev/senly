<script setup lang="ts">
import type {
	ContextMenuItemEmits,
	ContextMenuItemProps as RekaContextMenuItemProps,
} from "reka-ui";
import { ContextMenuItem, useForwardPropsEmits } from "reka-ui";

export interface ContextMenuItemProps extends RekaContextMenuItemProps {
	variant?: "default" | "destructive";
}

const { variant = "default", ...props } = defineProps<ContextMenuItemProps>();
const emits = defineEmits<ContextMenuItemEmits>();
const forwarded = useForwardPropsEmits(() => props, emits);
</script>

<template>
	<ContextMenuItem
		v-bind="forwarded"
		data-slot="context-menu-item"
		:data-variant="variant"
		:class="[
			'senly-menu__item',
			variant === 'destructive' ? 'senly-menu__item--destructive' : undefined,
		]"
	>
		<slot />
	</ContextMenuItem>
</template>
