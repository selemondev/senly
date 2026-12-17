<script setup lang="ts">
import type { FieldRootProps } from "reka-ui";
import { FieldRoot, useForwardProps } from "reka-ui";
import { computed } from "vue";

import { provideFieldRequired } from "./field-required";

export interface FieldProps extends Omit<FieldRootProps, "required"> {
	required?: boolean;
}

const props = withDefaults(defineProps<FieldProps>(), { required: false });
const forwarded = useForwardProps(
	computed(() => {
		const { required: _required, ...rest } = props;
		return rest;
	}),
);
provideFieldRequired(computed(() => props.required));
</script>

<template>
	<FieldRoot
		v-slot="slotProps"
		v-bind="forwarded"
		data-slot="field"
		:data-required="required ? 'true' : undefined"
		class="senly-field"
	>
		<slot v-bind="slotProps" />
	</FieldRoot>
</template>
