<script setup lang="ts">
import type { ToastNode } from "./toast-store";

defineProps<{ node?: ToastNode }>();
</script>

<template>
	<template v-if="typeof node === 'string'">{{ node }}</template>
	<component :is="node" v-else-if="node !== undefined" />
</template>
