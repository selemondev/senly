<script setup lang="ts">
import { injectTabsRootContext, TabsList } from "reka-ui";
import { onBeforeUnmount, onMounted, useTemplateRef } from "vue";

import { trackTabIndicator } from "../../lib/tabs-indicator";
import { provideTabsListContext } from "./tabs-context";

export interface TabsListProps {
	/** Selects a tab as soon as it receives keyboard focus. */
	activateOnFocus?: boolean;
	loopFocus?: boolean;
}

const props = withDefaults(defineProps<TabsListProps>(), {
	activateOnFocus: false,
	loopFocus: true,
});
const root = injectTabsRootContext();
const indicator = useTemplateRef<HTMLSpanElement>("indicator");
let stopTracking: (() => void) | undefined;
onMounted(() => {
	if (indicator.value) stopTracking = trackTabIndicator(indicator.value);
});
onBeforeUnmount(() => stopTracking?.());

provideTabsListContext({ activateOnFocus: () => props.activateOnFocus });
</script>

<template>
	<TabsList as-child :loop="loopFocus">
		<div
			role="tablist"
			:tabindex="undefined"
			:aria-orientation="
				root.orientation.value === 'vertical' ? 'vertical' : undefined
			"
			:data-orientation="root.orientation.value"
			data-slot="tabs-list"
			class="senly-tabs__list"
		>
			<span
				ref="indicator"
				role="presentation"
				data-slot="tabs-indicator"
				:data-orientation="root.orientation.value"
				class="senly-tabs__indicator"
			/>
			<slot />
		</div>
	</TabsList>
</template>
