<script setup lang="ts">
import type { HoverCardContentEmits } from "reka-ui";
import {
	injectHoverCardRootContext,
	HoverCardContent,
	HoverCardPortal,
	useEmitAsProps,
} from "reka-ui";
import { shallowRef } from "vue";

import { usePopupState } from "./popup-state";

export interface HoverCardContentProps {
	side?: "top" | "right" | "bottom" | "left";
	align?: "start" | "center" | "end";
	sideOffset?: number;
}

defineOptions({ inheritAttrs: false });
withDefaults(defineProps<HoverCardContentProps>(), {
	side: "bottom",
	align: "center",
	sideOffset: 8,
});
const emits = defineEmits<HoverCardContentEmits>();
const listeners = useEmitAsProps(emits);

const root = injectHoverCardRootContext();
const content = shallowRef<{ $el: unknown }>();
const { attrs, forceMount } = usePopupState(root.open, () => {
	const element = content.value?.$el;
	return element instanceof HTMLElement ? element : null;
});

const anchorVars = {
	"--anchor-width": "var(--reka-hover-card-trigger-width)",
	"--available-width": "var(--reka-hover-card-content-available-width)",
	"--available-height": "var(--reka-hover-card-content-available-height)",
	"--transform-origin": "var(--reka-hover-card-content-transform-origin)",
};
</script>

<template>
	<HoverCardPortal>
		<HoverCardContent
			ref="content"
			class="senly-popover senly-popover__positioner"
			:style="anchorVars"
			:side="side"
			:align="align"
			:side-offset="sideOffset"
			:force-mount="forceMount"
			data-slot="hover-card-content"
			v-bind="{ ...attrs, ...listeners, ...$attrs }"
		>
			<slot />
		</HoverCardContent>
	</HoverCardPortal>
</template>
