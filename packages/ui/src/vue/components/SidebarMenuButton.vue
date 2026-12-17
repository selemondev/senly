<script setup lang="ts">
import type { PrimitiveProps } from "reka-ui";
import { Primitive } from "reka-ui";
import type { HTMLAttributes } from "vue";
import { computed, inject } from "vue";

import { cn } from "../../lib/utils";
import { sidebarKey } from "./sidebar-context";
import Tooltip from "./Tooltip.vue";
import TooltipContent from "./TooltipContent.vue";
import TooltipTrigger from "./TooltipTrigger.vue";

export interface SidebarMenuButtonProps extends PrimitiveProps {
	isActive?: boolean;
	/** Names the row and shows as a tooltip while the sidebar is collapsed. */
	tooltip?: string;
	class?: HTMLAttributes["class"];
}

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<SidebarMenuButtonProps>(), {
	as: "button",
	isActive: false,
	tooltip: undefined,
});
const sidebar = inject(sidebarKey, null);
const iconOnly = computed(
	() => sidebar?.open.value === false && props.tooltip !== undefined,
);
const native = computed(() => props.as === "button" && !props.asChild);
</script>

<template>
	<Tooltip v-if="iconOnly">
		<TooltipTrigger as-child>
			<Primitive
				:as="as"
				:as-child="asChild"
				:type="native ? 'button' : undefined"
				data-slot="sidebar-menu-button"
				:data-active="isActive ? 'true' : undefined"
				:aria-label="tooltip"
				v-bind="$attrs"
				:class="cn('senly-sidebar__menu-button', props.class)"
			>
				<slot />
			</Primitive>
		</TooltipTrigger>
		<TooltipContent side="right">{{ tooltip }}</TooltipContent>
	</Tooltip>
	<Primitive
		v-else
		:as="as"
		:as-child="asChild"
		:type="native ? 'button' : undefined"
		data-slot="sidebar-menu-button"
		:data-active="isActive ? 'true' : undefined"
		v-bind="$attrs"
		:class="cn('senly-sidebar__menu-button', props.class)"
	>
		<slot />
	</Primitive>
</template>
