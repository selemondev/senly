<script setup lang="ts">
import { shallowReactive, shallowRef, useTemplateRef } from "vue";

import type { ToolbarOrientation } from "./toolbar-context";
import {
	provideToolbarContext,
	provideToolbarDisabled,
} from "./toolbar-context";

export interface ToolbarProps {
	orientation?: ToolbarOrientation;
	loopFocus?: boolean;
	disabled?: boolean;
}

const props = withDefaults(defineProps<ToolbarProps>(), {
	orientation: "horizontal",
	loopFocus: true,
	disabled: false,
});

const root = useTemplateRef<HTMLElement>("root");
const stops = shallowReactive(new Map<string, () => boolean>());
const current = shallowRef<string>();

provideToolbarDisabled({ disabled: () => props.disabled });
provideToolbarContext({
	orientation: () => props.orientation,
	register(id, focusable) {
		stops.set(id, focusable);
		return () => stops.delete(id);
	},
	focus(id) {
		current.value = id;
	},
	isTabStop(id) {
		if (current.value !== undefined && stops.has(current.value))
			return current.value === id;
		for (const [key, focusable] of stops) if (focusable()) return key === id;
		return false;
	},
});

const STEPS: Record<ToolbarOrientation, Record<string, number>> = {
	horizontal: { ArrowLeft: -1, ArrowRight: 1 },
	vertical: { ArrowUp: -1, ArrowDown: 1 },
};

function onKeydown(event: KeyboardEvent) {
	const items = Array.from(
		root.value?.querySelectorAll<HTMLElement>(
			"[data-slot='toolbar-button'], [data-slot='toolbar-link']",
		) ?? [],
	).filter((item) => !item.matches(":disabled"));
	const index = items.findIndex((item) => item === event.target);
	if (index === -1) return;
	const step = STEPS[props.orientation][event.key];
	let next: number;
	if (event.key === "Home") next = 0;
	else if (event.key === "End") next = items.length - 1;
	else if (step === undefined) return;
	else if (props.loopFocus) next = (index + step + items.length) % items.length;
	else next = Math.min(Math.max(index + step, 0), items.length - 1);
	event.preventDefault();
	items[next]?.focus();
}
</script>

<template>
	<div
		ref="root"
		role="toolbar"
		:aria-orientation="orientation"
		:data-orientation="orientation"
		:data-disabled="disabled ? '' : undefined"
		data-slot="toolbar"
		class="senly-toolbar"
		@keydown="onKeydown"
	>
		<slot />
	</div>
</template>
