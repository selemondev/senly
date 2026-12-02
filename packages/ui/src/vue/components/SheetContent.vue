<script setup lang="ts">
import DialogSurface from "./DialogSurface.vue";

export type SheetSide = "top" | "right" | "bottom" | "left";

export interface SheetContentProps {
	showClose?: boolean;
	side?: SheetSide;
}

withDefaults(defineProps<SheetContentProps>(), {
	showClose: true,
	side: "right",
});
</script>

<template>
	<DialogSurface
		part="sheet"
		surface="senly-sheet"
		:show-close="showClose"
		:side="side"
	>
		<slot />
	</DialogSurface>
</template>
