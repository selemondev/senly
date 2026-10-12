<script setup lang="ts">
import type { SelectContentEmits } from "reka-ui";
import {
	injectSelectRootContext,
	SelectContent,
	SelectPortal,
	SelectViewport,
} from "reka-ui";

import { useTransitionStatus } from "./transition-status";

export interface SelectContentProps {
	side?: "top" | "right" | "bottom" | "left";
	align?: "start" | "center" | "end";
	sideOffset?: number;
}

withDefaults(defineProps<SelectContentProps>(), {
	side: "bottom",
	align: "start",
	sideOffset: 6,
});
const emits = defineEmits<SelectContentEmits>();

const root = injectSelectRootContext();
const status = useTransitionStatus(root.open, () =>
	document.getElementById(root.contentId),
);

// Base UI's positioner variables, which @senly/ui's select CSS reads.
const anchorVars = {
	"--anchor-width": "var(--reka-select-trigger-width)",
	"--available-width": "var(--reka-select-content-available-width)",
	"--available-height": "var(--reka-select-content-available-height)",
	"--transform-origin": "var(--reka-select-content-transform-origin)",
};
</script>

<template>
	<SelectPortal>
		<!-- reka-ui copies the content's z-index onto its positioner wrapper, so the positioner class sits here. -->
		<SelectContent
			position="popper"
			:side="side"
			:align="align"
			:side-offset="sideOffset"
			:collision-padding="5"
			:force-mount="status === 'ending' ? true : undefined"
			data-slot="select-content"
			:data-open="root.open.value ? '' : undefined"
			:data-closed="root.open.value ? undefined : ''"
			:data-starting-style="status === 'starting' ? '' : undefined"
			:data-ending-style="status === 'ending' ? '' : undefined"
			class="senly-select senly-select__positioner"
			:style="anchorVars"
			@close-auto-focus="emits('closeAutoFocus', $event)"
			@escape-key-down="emits('escapeKeyDown', $event)"
			@pointer-down-outside="emits('pointerDownOutside', $event)"
		>
			<SelectViewport>
				<slot />
			</SelectViewport>
		</SelectContent>
	</SelectPortal>
</template>
