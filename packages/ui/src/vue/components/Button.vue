<script setup lang="ts">
import type { PrimitiveProps } from "reka-ui";
import { Primitive } from "reka-ui";
import { computed } from "vue";

import { SpinnerIcon } from "./icons";
import type { ButtonSize, ButtonVariant } from "./variants";
import { buttonVariants } from "./variants";

export interface ButtonProps extends PrimitiveProps {
	variant?: ButtonVariant;
	size?: ButtonSize;
	type?: "button" | "submit" | "reset";
	disabled?: boolean;
	/** Keeps a disabled button in the tab order, marked with `aria-disabled`. */
	focusableWhenDisabled?: boolean;
	/** Shows the spinner and blocks activation while keeping focus on the button. */
	pending?: boolean;
}

const props = withDefaults(defineProps<ButtonProps>(), {
	as: "button",
	variant: "default",
	size: "default",
	type: "button",
});

const native = computed(() => props.as === "button" && !props.asChild);
const inactive = computed(() => props.disabled || props.pending);
const focusable = computed(() => props.pending || props.focusableWhenDisabled);
const blocked = computed(
	() => inactive.value && (!native.value || focusable.value),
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
		:disabled="native && !focusable ? inactive : undefined"
		:role="native ? undefined : 'button'"
		:aria-disabled="blocked ? 'true' : focusable ? 'false' : undefined"
		:aria-busy="pending ? 'true' : undefined"
		:tabindex="!native && inactive && !focusable ? -1 : 0"
		:data-disabled="inactive ? '' : undefined"
		:data-pending="pending ? 'true' : undefined"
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
			<SpinnerIcon />
		</span>
	</Primitive>
</template>
