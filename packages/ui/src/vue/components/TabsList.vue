<script setup lang="ts">
import { injectTabsRootContext, TabsList } from "reka-ui";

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
			<slot />
		</div>
	</TabsList>
</template>
