<script setup lang="ts">
import type { SplitterGroupProps } from "reka-ui";
import { SplitterGroup, useForwardProps } from "reka-ui";
import { computed } from "vue";

export interface ResizablePanelGroupProps extends Omit<
	SplitterGroupProps,
	"direction"
> {
	orientation?: "horizontal" | "vertical";
}

const props = withDefaults(defineProps<ResizablePanelGroupProps>(), {
	orientation: "horizontal",
});
const emit = defineEmits<{ layout: [sizes: number[]] }>();
const forwarded = useForwardProps(
	computed(() => {
		const { orientation: _orientation, ...rest } = props;
		return rest;
	}),
);
</script>

<template>
	<SplitterGroup
		v-bind="forwarded"
		:direction="orientation"
		data-slot="resizable-panel-group"
		class="senly-resizable"
		@layout="emit('layout', $event)"
	>
		<slot />
	</SplitterGroup>
</template>
