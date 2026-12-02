<script setup lang="ts">
import Input from "./Input.vue";
import type { InputProps } from "./Input.vue";

const props = withDefaults(defineProps<InputProps>(), { type: "text" });
const model = defineModel<string | number>();
</script>

<template>
	<Input
		v-model="model"
		:type="props.type"
		data-slot="input-group-control"
		class="senly-input-group__control"
	/>
</template>
