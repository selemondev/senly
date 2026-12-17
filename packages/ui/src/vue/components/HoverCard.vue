<script setup lang="ts">
import type { HoverCardRootEmits } from "reka-ui";
import { HoverCardRoot, useForwardPropsEmits } from "reka-ui";
import { provide, shallowRef } from "vue";

import {
	CLOSE_DELAY,
	hoverCardDelaysKey,
	OPEN_DELAY,
} from "./hover-card-delays";

export interface HoverCardProps {
	open?: boolean;
	defaultOpen?: boolean;
	enableTouch?: boolean;
}

const props = withDefaults(defineProps<HoverCardProps>(), {
	open: undefined,
	defaultOpen: false,
	enableTouch: false,
});
const emits = defineEmits<HoverCardRootEmits>();
const forwarded = useForwardPropsEmits(props, emits);

const delay = shallowRef(OPEN_DELAY);
const closeDelay = shallowRef(CLOSE_DELAY);
provide(hoverCardDelaysKey, { delay, closeDelay });
</script>

<template>
	<HoverCardRoot
		v-bind="forwarded"
		:open-delay="delay"
		:close-delay="closeDelay"
	>
		<slot />
	</HoverCardRoot>
</template>
