<script setup lang="ts">
import type { StringOrNumber } from "reka-ui";
import { injectTabsRootContext, TabsContent } from "reka-ui";
import type { HTMLAttributes } from "vue";
import { computed } from "vue";

import { cn } from "../../lib/utils";

export interface TabsContentProps {
	value: StringOrNumber;
	class?: HTMLAttributes["class"];
	/** Keeps the inactive panel in the DOM, hidden. */
	keepMounted?: boolean;
}

const props = defineProps<TabsContentProps>();
const root = injectTabsRootContext();
const selected = computed(() => root.modelValue.value === props.value);
</script>

<template>
	<TabsContent
		v-if="selected || keepMounted"
		:value="value"
		force-mount
		:hidden="selected ? undefined : ''"
		data-slot="tabs-content"
		:class="cn('senly-tabs__panel', props.class)"
	>
		<slot />
	</TabsContent>
</template>
