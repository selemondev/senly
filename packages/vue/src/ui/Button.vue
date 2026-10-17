<script setup lang="ts">
import type { PrimitiveProps } from "reka-ui";
import { Primitive } from "reka-ui";
import { computed } from "vue";

import type { ButtonSize, ButtonVariant } from "./variants";
import { buttonVariants } from "./variants";

export interface ButtonProps extends PrimitiveProps {
	variant?: ButtonVariant;
	size?: ButtonSize;
	type?: "button" | "submit" | "reset";
	disabled?: boolean;
	/** Keeps a disabled button in the tab order, announced via `aria-disabled`, as in Base UI. */
	focusableWhenDisabled?: boolean;
}

const props = withDefaults(defineProps<ButtonProps>(), {
	as: "button",
	variant: "default",
	size: "default",
	type: "button",
});

const native = computed(() => props.as === "button" && !props.asChild);
// Without the native `disabled` attribute the element still receives events, so activation is swallowed here.
const blocked = computed(
	() => props.disabled && (!native.value || props.focusableWhenDisabled),
);

function guardDisabled(event: Event) {
	if (!blocked.value) return;
	if (event instanceof KeyboardEvent && event.key === "Tab") return;
	event.preventDefault();
	event.stopImmediatePropagation();
}
</script>

<template>
	<Primitive
		:as="as"
		:as-child="asChild"
		:type="native ? type : undefined"
		:disabled="native && !focusableWhenDisabled ? disabled : undefined"
		:role="native ? undefined : 'button'"
		:aria-disabled="
			blocked ? 'true' : focusableWhenDisabled ? 'false' : undefined
		"
		:tabindex="!native && disabled && !focusableWhenDisabled ? -1 : 0"
		:data-disabled="disabled ? '' : undefined"
		data-slot="button"
		:data-variant="variant"
		:data-size="size"
		:class="buttonVariants({ variant, size })"
		@click="guardDisabled"
		@mousedown="guardDisabled"
		@pointerdown="guardDisabled"
		@keydown="guardDisabled"
	>
		<slot />
		<span v-if="!asChild" data-slot="button-spinner" aria-hidden="true">
			<svg
				viewBox="0 0 16 16"
				fill="none"
				stroke="currentColor"
				stroke-width="1.5"
				stroke-linecap="round"
				stroke-linejoin="round"
				aria-hidden="true"
			>
				<path d="M8 2a6 6 0 1 0 6 6" />
			</svg>
		</span>
	</Primitive>
</template>
