<script setup lang="ts">
import type { ComboboxInputEmits, ComboboxInputProps } from "reka-ui";
import { ComboboxAnchor, ComboboxInput, useForwardPropsEmits } from "reka-ui";

import { useFieldRequired } from "./field-required";

const props = defineProps<ComboboxInputProps>();
const emits = defineEmits<ComboboxInputEmits>();
const forwarded = useForwardPropsEmits(props, emits);
const required = useFieldRequired();
</script>

<template>
	<ComboboxAnchor as-child>
		<ComboboxInput
			v-bind="forwarded"
			aria-haspopup="listbox"
			data-slot="combobox-input"
			:aria-required="required ? 'true' : undefined"
			class="senly-input"
		/>
	</ComboboxAnchor>
</template>
