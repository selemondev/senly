<script setup lang="ts">
import { FieldLabel } from "reka-ui";

import { useFieldRequired } from "./field-required";

export interface FieldLabelProps {
	for?: string;
	required?: boolean;
}

const props = withDefaults(defineProps<FieldLabelProps>(), {
	for: undefined,
	required: undefined,
});
const fieldRequired = useFieldRequired();
</script>

<template>
	<FieldLabel
		:for="props.for"
		data-slot="field-label"
		class="senly-field__label"
	>
		<slot />
		<span
			v-if="props.required ?? fieldRequired"
			class="senly-field__required"
			aria-hidden="true"
			>*</span
		>
	</FieldLabel>
</template>
