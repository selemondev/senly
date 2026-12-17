<script setup lang="ts">
import {
	injectAccordionItemContext,
	injectAccordionRootContext,
	injectCollapsibleRootContext,
	useId,
} from "reka-ui";
import type { HTMLAttributes } from "vue";
import { useTemplateRef } from "vue";

import { cn } from "../../lib/utils";
import { usePanelPresence } from "./panel-presence";

export interface AccordionContentProps {
	class?: HTMLAttributes["class"];
	/** Keeps the closed panel in the DOM, hidden. */
	keepMounted?: boolean;
}

const props = defineProps<AccordionContentProps>();
const root = injectAccordionRootContext();
const item = injectAccordionItemContext();
const panelContext = injectCollapsibleRootContext();
panelContext.contentId ||= useId(undefined, "senly-accordion-content");

const panel = useTemplateRef<HTMLElement>("panel");
const { present, status, size } = usePanelPresence(
	item.open,
	() => panel.value,
);
</script>

<template>
	<div
		v-if="present || keepMounted"
		:id="panelContext.contentId"
		ref="panel"
		role="region"
		:aria-labelledby="item.triggerId"
		:hidden="present ? undefined : ''"
		:data-orientation="root.orientation"
		:data-open="item.open.value ? '' : undefined"
		:data-closed="item.open.value ? undefined : ''"
		:data-disabled="item.dataDisabled.value"
		:data-starting-style="status === 'starting' ? '' : undefined"
		:data-ending-style="status === 'ending' ? '' : undefined"
		:style="{ '--accordion-panel-height': size }"
		data-slot="accordion-content"
		class="senly-accordion__panel"
	>
		<div :class="cn('senly-accordion__panel-inner', props.class)">
			<slot />
		</div>
	</div>
</template>
