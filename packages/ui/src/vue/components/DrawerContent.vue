<script setup lang="ts">
import DialogSurface from "./DialogSurface.vue";
</script>

<template>
	<DialogSurface part="drawer" surface="senly-drawer" handle>
		<slot />
	</DialogSurface>
</template>
