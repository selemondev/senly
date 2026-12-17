<script setup lang="ts">
import type { DropdownMenuContentEmits } from "reka-ui";
import {
	injectDropdownMenuRootContext,
	DropdownMenuContent,
	DropdownMenuPortal,
	useEmitAsProps,
} from "reka-ui";
import { computed, shallowRef } from "vue";

import { usePopupState } from "./popup-state";

export interface DropdownMenuContentProps {
	side?: "top" | "right" | "bottom" | "left";
	align?: "start" | "center" | "end";
	sideOffset?: number;
}

withDefaults(defineProps<DropdownMenuContentProps>(), {
	side: "bottom",
	align: "start",
	sideOffset: 6,
});

defineOptions({ inheritAttrs: false });
const emits = defineEmits<DropdownMenuContentEmits>();
const listeners = useEmitAsProps(emits);
const root = injectDropdownMenuRootContext();
const open = computed(() => root.open.value);
const content = shallowRef<{ $el: unknown }>();
const { attrs, forceMount } = usePopupState(open, () => {
	const element = content.value?.$el;
	return element instanceof HTMLElement ? element : null;
});

const anchorVars = {
	"--anchor-width": "var(--reka-dropdown-menu-trigger-width)",
	"--available-width": "var(--reka-dropdown-menu-content-available-width)",
	"--available-height": "var(--reka-dropdown-menu-content-available-height)",
	"--transform-origin": "var(--reka-dropdown-menu-content-transform-origin)",
};
</script>

<template>
	<DropdownMenuPortal>
		<DropdownMenuContent
			ref="content"
			class="senly-menu senly-menu__positioner"
			:style="anchorVars"
			:side="side"
			:align="align"
			:side-offset="sideOffset"
			:force-mount="forceMount"
			data-slot="dropdown-menu-content"
			v-bind="{ ...attrs, ...listeners, ...$attrs }"
		>
			<slot />
		</DropdownMenuContent>
	</DropdownMenuPortal>
</template>
