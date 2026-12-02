<script setup lang="ts">
import type { SelectContentEmits } from "reka-ui";
import {
	injectSelectRootContext,
	SelectContent,
	SelectPortal,
	SelectViewport,
} from "reka-ui";

import { isPointerOpen, markPointerOpen } from "./select-open-source";
import { useTransitionStatus } from "./transition-status";

export interface SelectContentProps {
	side?: "top" | "right" | "bottom" | "left";
	align?: "start" | "center" | "end";
	sideOffset?: number;
	nonce?: string;
}

withDefaults(defineProps<SelectContentProps>(), {
	side: "bottom",
	align: "start",
	sideOffset: 6,
	nonce: undefined,
});
const emits = defineEmits<SelectContentEmits>();

const root = injectSelectRootContext();
const status = useTransitionStatus(root.open, () =>
	document.getElementById(root.contentId),
);

function keepPointerOpenUnhighlighted(event: FocusEvent) {
	const content = event.currentTarget;
	if (!isPointerOpen(root) || !(content instanceof HTMLElement)) return;
	const target = event.target;
	if (target === content || !(target instanceof Element)) return;
	if (target.getAttribute("aria-selected") === "true") return;
	content.focus({ preventScroll: true });
}

function endPointerOpen() {
	markPointerOpen(root, false);
}

const anchorVars = {
	"--anchor-width": "var(--reka-select-trigger-width)",
	"--available-width": "var(--reka-select-content-available-width)",
	"--available-height": "var(--reka-select-content-available-height)",
	"--transform-origin": "var(--reka-select-content-transform-origin)",
};
</script>

<template>
	<SelectPortal>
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
			@focusin="keepPointerOpenUnhighlighted"
			@keydown.capture="endPointerOpen"
			@pointermove.capture="endPointerOpen"
		>
			<SelectViewport :nonce="nonce">
				<slot />
			</SelectViewport>
		</SelectContent>
	</SelectPortal>
</template>
