<script setup lang="ts">
import type { ComboboxContentEmits } from "reka-ui";
import {
	ComboboxContent,
	ComboboxPortal,
	injectComboboxRootContext,
} from "reka-ui";

import { useTransitionStatus } from "./transition-status";

export interface ComboboxContentProps {
	sideOffset?: number;
}

withDefaults(defineProps<ComboboxContentProps>(), { sideOffset: 6 });
const emits = defineEmits<ComboboxContentEmits>();

const root = injectComboboxRootContext();
const status = useTransitionStatus(root.open, () =>
	document.getElementById(root.contentId),
);

const anchorVars = {
	"--anchor-width": "var(--reka-combobox-trigger-width)",
	"--available-width": "var(--reka-combobox-content-available-width)",
	"--available-height": "var(--reka-combobox-content-available-height)",
	"--transform-origin": "var(--reka-combobox-content-transform-origin)",
};
</script>

<template>
	<ComboboxPortal>
		<ComboboxContent
			position="popper"
			:side-offset="sideOffset"
			:collision-padding="5"
			:force-mount="status === 'ending' ? true : undefined"
			data-slot="combobox-content"
			:data-open="root.open.value ? '' : undefined"
			:data-closed="root.open.value ? undefined : ''"
			:data-starting-style="status === 'starting' ? '' : undefined"
			:data-ending-style="status === 'ending' ? '' : undefined"
			class="senly-select senly-select__positioner"
			:style="anchorVars"
			@escape-key-down="emits('escapeKeyDown', $event)"
			@focus-outside="emits('focusOutside', $event)"
			@interact-outside="emits('interactOutside', $event)"
			@pointer-down-outside="emits('pointerDownOutside', $event)"
		>
			<slot />
		</ComboboxContent>
	</ComboboxPortal>
</template>
