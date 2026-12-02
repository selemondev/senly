<script setup lang="ts">
import Button from "./Button.vue";
import type { ButtonProps } from "./Button.vue";

export interface InputGroupButtonProps extends Omit<ButtonProps, "size"> {
	size?: "xs" | "sm" | "icon-xs" | "icon-sm";
}

const props = withDefaults(defineProps<InputGroupButtonProps>(), {
	as: "button",
	variant: "ghost",
	size: "xs",
	type: "button",
});
</script>

<template>
	<Button v-bind="props"><slot /></Button>
</template>
