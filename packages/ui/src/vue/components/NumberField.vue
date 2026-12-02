<script setup lang="ts">
import type { NumberFieldRootEmits, NumberFieldRootProps } from "reka-ui";
import {
	NumberFieldDecrement,
	NumberFieldIncrement,
	NumberFieldInput,
	NumberFieldRoot,
	useForwardPropsEmits,
} from "reka-ui";
import { computed } from "vue";

import { useFieldRequired } from "./field-required";

export interface NumberFieldProps extends Omit<
	NumberFieldRootProps,
	"formatOptions"
> {
	format?: Intl.NumberFormatOptions;
	placeholder?: string;
}

const props = withDefaults(defineProps<NumberFieldProps>(), {
	stepSnapping: false,
	disableWheelChange: true,
});
const emits = defineEmits<NumberFieldRootEmits>();
const forwarded = useForwardPropsEmits(
	computed(() => {
		const { placeholder: _placeholder, format: _format, ...rest } = props;
		return rest;
	}),
	emits,
);
const required = useFieldRequired();
</script>

<template>
	<NumberFieldRoot
		v-bind="forwarded"
		:format-options="format"
		data-slot="number-field"
		class="senly-number-field"
	>
		<div role="group" class="senly-number-field__group">
			<NumberFieldDecrement
				class="senly-number-field__button"
				aria-label="Decrease"
			>
				<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path
						d="M4 8h8"
						stroke="currentColor"
						stroke-width="1.5"
						stroke-linecap="round"
					/>
				</svg>
			</NumberFieldDecrement>
			<NumberFieldInput
				data-slot="number-field-input"
				:aria-required="required ? 'true' : undefined"
				:placeholder="placeholder"
				class="senly-number-field__input"
			/>
			<NumberFieldIncrement
				class="senly-number-field__button"
				aria-label="Increase"
			>
				<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path
						d="M8 4v8M4 8h8"
						stroke="currentColor"
						stroke-width="1.5"
						stroke-linecap="round"
					/>
				</svg>
			</NumberFieldIncrement>
		</div>
	</NumberFieldRoot>
</template>
