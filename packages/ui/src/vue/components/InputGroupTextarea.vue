<script setup lang="ts">
import Textarea from "./Textarea.vue";

const model = defineModel<string>();
</script>

<template>
	<Textarea
		v-model="model"
		data-slot="input-group-control"
		class="senly-input-group__control"
	/>
</template>
