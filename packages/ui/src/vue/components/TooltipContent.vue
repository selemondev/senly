<script setup lang="ts">
import type { TooltipContentEmits } from "reka-ui";
import {
	injectTooltipRootContext,
	TooltipContent,
	TooltipPortal,
	useEmitAsProps,
} from "reka-ui";
import { shallowRef } from "vue";

import { usePopupState } from "./popup-state";

export interface TooltipContentProps {
	side?: "top" | "right" | "bottom" | "left";
	align?: "start" | "center" | "end";
	sideOffset?: number;
}

defineOptions({ inheritAttrs: false });
withDefaults(defineProps<TooltipContentProps>(), {
	side: "top",
	align: undefined,
	sideOffset: 6,
});
const emits = defineEmits<TooltipContentEmits>();
const listeners = useEmitAsProps(emits);

const root = injectTooltipRootContext();
const content = shallowRef<{ $el: unknown }>();
const { attrs, forceMount } = usePopupState(root.open, () => {
	const element = content.value?.$el;
	return element instanceof HTMLElement ? element : null;
});

const anchorVars = {
	"--anchor-width": "var(--reka-tooltip-trigger-width)",
	"--available-width": "var(--reka-tooltip-content-available-width)",
	"--available-height": "var(--reka-tooltip-content-available-height)",
	"--transform-origin": "var(--reka-tooltip-content-transform-origin)",
};
</script>

<template>
	<TooltipPortal>
		<TooltipContent
			ref="content"
			class="senly-tooltip senly-tooltip__positioner"
			:style="anchorVars"
			:side="side"
			:align="align"
			:side-offset="sideOffset"
			:force-mount="forceMount"
			data-slot="tooltip-content"
			v-bind="{ ...attrs, ...listeners, ...$attrs }"
		>
			<slot />
		</TooltipContent>
	</TooltipPortal>
</template>
