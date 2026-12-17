<script setup lang="ts">
import DialogSurface from "./DialogSurface.vue";

export interface DialogContentProps {
	showClose?: boolean;
}

withDefaults(defineProps<DialogContentProps>(), { showClose: true });
</script>

<template>
	<DialogSurface part="dialog" surface="senly-dialog" :show-close="showClose">
		<slot />
	</DialogSurface>
</template>
