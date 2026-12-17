<script setup lang="ts">
import { TooltipProvider } from "reka-ui";

export interface TooltipProviderProps {
	delay?: number;
	timeout?: number;
	disableHoverableContent?: boolean;
	disableClosingTrigger?: boolean;
	disabled?: boolean;
	ignoreNonKeyboardFocus?: boolean;
}

withDefaults(defineProps<TooltipProviderProps>(), {
	delay: 400,
	timeout: 400,
	disableHoverableContent: undefined,
	disableClosingTrigger: undefined,
	disabled: undefined,
	ignoreNonKeyboardFocus: undefined,
});
</script>

<template>
	<TooltipProvider
		:delay-duration="delay"
		:skip-delay-duration="timeout"
		:disable-hoverable-content="disableHoverableContent"
		:disable-closing-trigger="disableClosingTrigger"
		:disabled="disabled"
		:ignore-non-keyboard-focus="ignoreNonKeyboardFocus"
	>
		<slot />
	</TooltipProvider>
</template>
