<script setup lang="ts">
import type { HTMLAttributes } from "vue";
import { computed } from "vue";

import { cn } from "../../lib/utils";
import { injectToolbarDisabled, useToolbarItem } from "./toolbar-context";

export interface ToolbarButtonProps {
	disabled?: boolean;
	/** Keeps a disabled button reachable with the arrow keys. */
	focusableWhenDisabled?: boolean;
	type?: "button" | "submit" | "reset";
	class?: HTMLAttributes["class"];
}

const props = withDefaults(defineProps<ToolbarButtonProps>(), {
	disabled: false,
	focusableWhenDisabled: true,
	type: "button",
});
const parent = injectToolbarDisabled();
const disabled = computed(() => parent.disabled() || props.disabled);
const native = computed(() => disabled.value && !props.focusableWhenDisabled);
const item = useToolbarItem(() => !native.value);

function guard(event: Event) {
	if (!disabled.value || native.value) return;
	if (
		event instanceof KeyboardEvent &&
		event.key !== "Enter" &&
		event.key !== " "
	)
		return;
	event.preventDefault();
	event.stopImmediatePropagation();
}
</script>

<template>
	<button
		:type="type"
		:disabled="native ? true : undefined"
		:tabindex="item.tabindex()"
		:aria-disabled="
			focusableWhenDisabled ? (disabled ? 'true' : 'false') : undefined
		"
		:data-disabled="disabled ? '' : undefined"
		:data-orientation="item.orientation()"
		:data-focusable="native ? undefined : ''"
		data-slot="toolbar-button"
		:class="cn('senly-toolbar__button', props.class)"
		@click="guard"
		@keydown="guard"
		@focus="item.onFocus"
	>
		<slot />
	</button>
</template>
