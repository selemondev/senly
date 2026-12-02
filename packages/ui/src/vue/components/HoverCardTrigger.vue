<script setup lang="ts">
import type { HoverCardTriggerProps as RekaHoverCardTriggerProps } from "reka-ui";
import {
	HoverCardTrigger,
	injectHoverCardRootContext,
	useForwardProps,
} from "reka-ui";
import { inject, watchEffect } from "vue";

import {
	CLOSE_DELAY,
	hoverCardDelaysKey,
	OPEN_DELAY,
} from "./hover-card-delays";

export interface HoverCardTriggerProps extends RekaHoverCardTriggerProps {
	delay?: number;
	closeDelay?: number;
}

const {
	delay = OPEN_DELAY,
	closeDelay = CLOSE_DELAY,
	...props
} = defineProps<HoverCardTriggerProps>();
const forwarded = useForwardProps(() => props);
const root = injectHoverCardRootContext();
const delays = inject(hoverCardDelaysKey, null);

watchEffect(() => {
	if (delays === null) return;
	delays.delay.value = delay;
	delays.closeDelay.value = closeDelay;
});
</script>

<template>
	<HoverCardTrigger
		v-bind="forwarded"
		data-slot="hover-card-trigger"
		:data-popup-open="root.open.value ? '' : undefined"
	>
		<slot />
	</HoverCardTrigger>
</template>
