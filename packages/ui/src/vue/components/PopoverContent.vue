<script setup lang="ts">
import type { PopoverContentEmits } from "reka-ui";
import {
	injectPopoverRootContext,
	PopoverContent,
	PopoverPortal,
	useEmitAsProps,
} from "reka-ui";
import { provide, shallowRef } from "vue";

import { popoverLabelsKey } from "./popover-labels";
import { usePopupState } from "./popup-state";

export interface PopoverContentProps {
	side?: "top" | "right" | "bottom" | "left";
	align?: "start" | "center" | "end";
	sideOffset?: number;
}

defineOptions({ inheritAttrs: false });
withDefaults(defineProps<PopoverContentProps>(), {
	side: "bottom",
	align: "center",
	sideOffset: 8,
});
const emits = defineEmits<PopoverContentEmits>();
const listeners = useEmitAsProps(emits);

const root = injectPopoverRootContext();
const { attrs, forceMount } = usePopupState(root.open, () =>
	document.getElementById(root.contentId),
);
const titleId = shallowRef<string>();
const descriptionId = shallowRef<string>();
provide(popoverLabelsKey, { titleId, descriptionId });

const anchorVars = {
	"--anchor-width": "var(--reka-popover-trigger-width)",
	"--available-width": "var(--reka-popover-content-available-width)",
	"--available-height": "var(--reka-popover-content-available-height)",
	"--transform-origin": "var(--reka-popover-content-transform-origin)",
};
</script>

<template>
	<PopoverPortal>
		<PopoverContent
			:side="side"
			:align="align"
			:side-offset="sideOffset"
			:force-mount="forceMount"
			v-bind="listeners"
			as-child
		>
			<div
				class="senly-popover senly-popover__positioner"
				:style="anchorVars"
				data-slot="popover-content"
				:aria-labelledby="titleId"
				:aria-describedby="descriptionId"
				v-bind="{ ...attrs, ...$attrs }"
			>
				<slot />
			</div>
		</PopoverContent>
	</PopoverPortal>
</template>
