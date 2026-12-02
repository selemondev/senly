<script setup lang="ts">
import DialogSurface from "./DialogSurface.vue";
</script>

<template>
	<DialogSurface part="alert-dialog" surface="senly-dialog" alert>
		<slot />
	</DialogSurface>
</template>
