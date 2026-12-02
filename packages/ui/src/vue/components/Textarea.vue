<script setup lang="ts">
import type { TextareaHTMLAttributes } from "vue";

import { useNativeValue } from "./native-value";

export type TextareaProps = TextareaHTMLAttributes;

defineOptions({ inheritAttrs: false });

const model = defineModel<string>();
const passthrough = useNativeValue(
	model,
	(value): value is string => String(value) === value,
);
</script>

<template>
	<textarea
		v-model="model"
		data-slot="textarea"
		class="senly-textarea"
		v-bind="passthrough()"
	/>
</template>
