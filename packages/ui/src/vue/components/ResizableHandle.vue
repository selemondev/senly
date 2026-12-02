<script setup lang="ts">
import type { SplitterResizeHandleProps } from "reka-ui";
import { SplitterResizeHandle, useForwardProps } from "reka-ui";
import { computed } from "vue";

export interface ResizableHandleProps extends SplitterResizeHandleProps {
	withHandle?: boolean;
}

const props = defineProps<ResizableHandleProps>();
const forwarded = useForwardProps(
	computed(() => {
		const { withHandle: _withHandle, ...rest } = props;
		return rest;
	}),
);
</script>

<template>
	<SplitterResizeHandle
		v-bind="forwarded"
		data-slot="resizable-handle"
		class="senly-resizable__handle"
	>
		<div v-if="withHandle" class="senly-resizable__grip" />
	</SplitterResizeHandle>
</template>
