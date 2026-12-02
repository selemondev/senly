<script setup lang="ts">
import type { CollapsibleTriggerProps } from "reka-ui";
import { CollapsibleTrigger, injectCollapsibleRootContext } from "reka-ui";

export type { CollapsibleTriggerProps };

const props = withDefaults(defineProps<CollapsibleTriggerProps>(), {
	as: "button",
});
const root = injectCollapsibleRootContext();
</script>

<template>
	<CollapsibleTrigger
		v-bind="props"
		tabindex="0"
		:aria-controls="root.open.value ? root.contentId || undefined : undefined"
		:data-panel-open="root.open.value ? '' : undefined"
		data-slot="collapsible-trigger"
	>
		<slot />
	</CollapsibleTrigger>
</template>
