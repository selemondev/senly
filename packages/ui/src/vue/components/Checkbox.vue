<script setup lang="ts">
import type { CheckboxRootEmits, CheckboxRootProps } from "reka-ui";
import { CheckboxIndicator, CheckboxRoot, useForwardPropsEmits } from "reka-ui";
import { computed, useTemplateRef } from "vue";

import {
	cancelLabelActivation,
	forwardChange,
	HIDDEN_INPUT_STYLE,
	useChoiceLabel,
} from "./choice-input";
import { CheckIcon } from "./icons";

defineOptions({ inheritAttrs: false });

const props = defineProps<CheckboxRootProps>();
const emits = defineEmits<CheckboxRootEmits>();
const forwarded = useForwardPropsEmits(
	computed(() => {
		const { id: _id, name: _name, ...rest } = props;
		return rest;
	}),
	emits,
);
const input = useTemplateRef<HTMLInputElement>("input");
const labelledBy = useChoiceLabel(input);
const formValue = computed(() =>
	String(props.value) === props.value ||
	Object.is(Number(props.value), props.value)
		? String(props.value)
		: "on",
);

function onSpace(event: KeyboardEvent) {
	if (event.currentTarget instanceof HTMLElement) event.currentTarget.click();
}
</script>

<template>
	<CheckboxRoot
		v-slot="{ state }"
		v-bind="{ ...$attrs, ...forwarded }"
		as="span"
		as-child
	>
		<span
			data-slot="checkbox"
			:tabindex="disabled ? -1 : 0"
			:disabled="undefined"
			:aria-labelledby="labelledBy"
			:aria-required="required ? 'true' : undefined"
			:data-checked="state === true ? '' : undefined"
			:data-unchecked="state === false ? '' : undefined"
			:data-indeterminate="state === 'indeterminate' ? '' : undefined"
			class="senly-checkbox"
			@click="cancelLabelActivation"
			@keydown.space.prevent="onSpace"
		>
			<CheckboxIndicator
				data-slot="checkbox-indicator"
				:data-checked="state === true ? '' : undefined"
				:data-indeterminate="state === 'indeterminate' ? '' : undefined"
				class="senly-checkbox__indicator"
			>
				<CheckIcon />
			</CheckboxIndicator>
		</span>
		<input
			ref="input"
			type="checkbox"
			tabindex="-1"
			aria-hidden="true"
			:id="id"
			:name="name"
			:value="formValue"
			:checked="state === true"
			:indeterminate="state === 'indeterminate'"
			:disabled="disabled || undefined"
			:required="required || undefined"
			:style="HIDDEN_INPUT_STYLE"
			@change="forwardChange"
		/>
	</CheckboxRoot>
</template>
