<script setup lang="ts">
import type { TooltipRootEmits, TooltipRootProps } from "reka-ui";
import {
	injectTooltipProviderContext,
	TooltipRoot,
	useForwardPropsEmits,
} from "reka-ui";

import TooltipProvider from "./TooltipProvider.vue";

const props = defineProps<TooltipRootProps>();
const emits = defineEmits<TooltipRootEmits>();
const forwarded = useForwardPropsEmits(props, emits);
const provided = injectTooltipProviderContext(null) !== null;
</script>

<template>
	<TooltipRoot v-if="provided" v-bind="forwarded">
		<slot />
	</TooltipRoot>
	<TooltipProvider v-else :delay="600">
		<TooltipRoot v-bind="forwarded">
			<slot />
		</TooltipRoot>
	</TooltipProvider>
</template>
