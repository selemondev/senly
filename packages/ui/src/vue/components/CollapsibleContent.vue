<script setup lang="ts">
import { injectCollapsibleRootContext, useId } from "reka-ui";
import type { HTMLAttributes } from "vue";
import { computed, useTemplateRef } from "vue";

import { cn } from "../../lib/utils";
import { usePanelPresence } from "./panel-presence";

export interface CollapsibleContentProps {
	class?: HTMLAttributes["class"];
	/** Keeps the closed panel in the DOM, hidden. */
	keepMounted?: boolean;
}

const props = defineProps<CollapsibleContentProps>();
const root = injectCollapsibleRootContext();
root.contentId ||= useId(undefined, "senly-collapsible-content");

const open = computed(() => root.open.value);
const panel = useTemplateRef<HTMLElement>("panel");
const { present, status, size } = usePanelPresence(open, () => panel.value);
</script>

<template>
	<div
		v-if="present || keepMounted"
		:id="root.contentId"
		ref="panel"
		:hidden="present ? undefined : ''"
		:data-open="open ? '' : undefined"
		:data-closed="open ? undefined : ''"
		:data-disabled="root.disabled?.value ? '' : undefined"
		:data-starting-style="status === 'starting' ? '' : undefined"
		:data-ending-style="status === 'ending' ? '' : undefined"
		:style="{ '--collapsible-panel-height': size }"
		data-slot="collapsible-content"
		class="senly-collapsible__panel"
	>
		<div :class="cn('senly-collapsible__panel-inner', props.class)">
			<slot />
		</div>
	</div>
</template>
