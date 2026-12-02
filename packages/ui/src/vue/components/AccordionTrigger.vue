<script setup lang="ts">
import type { PrimitiveProps } from "reka-ui";
import {
	AccordionHeader,
	AccordionTrigger,
	injectAccordionItemContext,
	injectCollapsibleRootContext,
} from "reka-ui";
import type { HTMLAttributes } from "vue";

import { cn } from "../../lib/utils";

export interface AccordionTriggerProps extends PrimitiveProps {
	class?: HTMLAttributes["class"];
}

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<AccordionTriggerProps>(), {
	as: "button",
});
const item = injectAccordionItemContext();
const panel = injectCollapsibleRootContext();
</script>

<template>
	<AccordionHeader
		:data-open="item.open.value ? '' : undefined"
		:data-closed="item.open.value ? undefined : ''"
		class="senly-accordion__header"
	>
		<AccordionTrigger
			v-bind="$attrs"
			:as="as"
			:as-child="asChild"
			tabindex="0"
			:aria-disabled="undefined"
			:aria-controls="
				item.open.value ? panel.contentId || undefined : undefined
			"
			:data-panel-open="item.open.value ? '' : undefined"
			data-slot="accordion-trigger"
			:class="cn('senly-accordion__trigger', props.class)"
		>
			<slot />
			<span class="senly-accordion__icon">
				<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path
						d="m4 6 4 4 4-4"
						stroke="currentColor"
						stroke-width="1.5"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
				</svg>
			</span>
		</AccordionTrigger>
	</AccordionHeader>
</template>
