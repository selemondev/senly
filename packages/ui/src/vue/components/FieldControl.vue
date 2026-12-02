<script setup lang="ts">
import type { FieldControlEmits, FieldControlProps } from "reka-ui";
import { FieldControl, useForwardPropsEmits } from "reka-ui";

import { useFieldRequired } from "./field-required";

const props = defineProps<FieldControlProps>();
const emits = defineEmits<FieldControlEmits>();
const forwarded = useForwardPropsEmits(props, emits);
const required = useFieldRequired();
</script>

<template>
	<FieldControl
		v-bind="forwarded"
		data-slot="field-control"
		:aria-required="required ? 'true' : undefined"
		class="senly-input"
	/>
</template>
