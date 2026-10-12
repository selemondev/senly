<script setup lang="ts">
export interface InputProps {
	type?: string;
}

withDefaults(defineProps<InputProps>(), { type: "text" });

const model = defineModel<string | number>();
</script>

<template>
	<input v-model="model" :type="type" data-slot="input" class="senly-input" />
</template>
