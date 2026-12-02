<script setup lang="ts">
import { AccordionRoot } from "reka-ui";
import { computed, shallowRef } from "vue";

export interface AccordionProps {
	modelValue?: string[];
	defaultValue?: string[];
	/** Lets more than one item stay open at a time. */
	multiple?: boolean;
	disabled?: boolean;
	orientation?: "vertical" | "horizontal";
}

const props = withDefaults(defineProps<AccordionProps>(), {
	modelValue: undefined,
	defaultValue: () => [],
	multiple: false,
	disabled: false,
	orientation: "vertical",
});
const emit = defineEmits<{ "update:modelValue": [value: string[]] }>();

const local = shallowRef(props.defaultValue);
const value = computed(() => props.modelValue ?? local.value);

function change(next: string | string[] | undefined) {
	const list = next === undefined ? [] : Array.isArray(next) ? next : [next];
	local.value = list;
	emit("update:modelValue", list);
}
</script>

<template>
	<AccordionRoot
		:type="multiple ? 'multiple' : 'single'"
		collapsible
		:model-value="multiple ? value : value[0]"
		:disabled="disabled"
		:orientation="orientation"
		:data-orientation="orientation"
		:data-disabled="disabled ? '' : undefined"
		data-slot="accordion"
		class="senly-accordion"
		@update:model-value="change"
	>
		<slot />
	</AccordionRoot>
</template>
