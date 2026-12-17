<script setup lang="ts">
import { useNativeValue } from "./native-value";

export interface InputProps {
	type?: string;
}

defineOptions({ inheritAttrs: false });
withDefaults(defineProps<InputProps>(), { type: "text" });

const model = defineModel<string | number>();
const passthrough = useNativeValue(
	model,
	(value): value is string | number =>
		String(value) === value || Object.is(Number(value), value),
);
</script>

<template>
	<input
		v-model="model"
		:type="type"
		data-slot="input"
		class="senly-input"
		v-bind="passthrough()"
	/>
</template>
