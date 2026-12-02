<script setup lang="ts">
import { AccordionItem, injectAccordionRootContext, useId } from "reka-ui";
import { computed } from "vue";

export interface AccordionItemProps {
	value?: string;
	disabled?: boolean;
}

const props = withDefaults(defineProps<AccordionItemProps>(), {
	value: undefined,
	disabled: false,
});
const emit = defineEmits<{ "update:open": [open: boolean] }>();

const root = injectAccordionRootContext();
const fallback = useId(undefined, "senly-accordion-item");
const itemValue = computed(() => props.value ?? fallback);
const open = computed(() => {
	const current = root.modelValue.value;
	return Array.isArray(current)
		? current.includes(itemValue.value)
		: current === itemValue.value;
});
</script>

<template>
	<AccordionItem
		:value="itemValue"
		:disabled="disabled"
		:data-open="open ? '' : undefined"
		:data-closed="open ? undefined : ''"
		data-slot="accordion-item"
		class="senly-accordion__item"
		@update:open="emit('update:open', $event)"
	>
		<slot />
	</AccordionItem>
</template>
