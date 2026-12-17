<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef } from "vue";

export interface TableProps {
	density?: "default" | "compact";
	stickyFirstColumn?: boolean;
	stickyLastColumn?: boolean;
}

defineOptions({ inheritAttrs: false });
withDefaults(defineProps<TableProps>(), {
	density: "default",
	stickyFirstColumn: false,
	stickyLastColumn: false,
});

const EDGE_SLACK_PX = 1;
const container = useTemplateRef<HTMLDivElement>("container");
let observer: ResizeObserver | undefined;

function update() {
	const element = container.value;
	if (!element) return;
	const hidden = element.scrollWidth - element.clientWidth;
	const start = Math.abs(element.scrollLeft);
	element.toggleAttribute("data-overflow-start", start > EDGE_SLACK_PX);
	element.toggleAttribute("data-overflow-end", hidden - start > EDGE_SLACK_PX);
}

onMounted(() => {
	const element = container.value;
	if (!element) return;
	update();
	observer = new ResizeObserver(update);
	observer.observe(element);
	if (element.firstElementChild) observer.observe(element.firstElementChild);
});

onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
	<div
		ref="container"
		data-slot="table-container"
		class="senly-table__container"
		@scroll.passive="update"
	>
		<table
			data-slot="table"
			:data-density="density === 'compact' ? 'compact' : undefined"
			:data-sticky-first="stickyFirstColumn ? '' : undefined"
			:data-sticky-last="stickyLastColumn ? '' : undefined"
			class="senly-table"
			v-bind="$attrs"
		>
			<slot />
		</table>
	</div>
</template>
