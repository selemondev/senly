<script setup lang="ts">
import type { ScrollAreaRootProps } from "reka-ui";
import {
	ScrollAreaCorner,
	ScrollAreaRoot,
	ScrollAreaScrollbar,
	ScrollAreaThumb,
	ScrollAreaViewport,
} from "reka-ui";

export type ScrollAreaProps = ScrollAreaRootProps;

const props = withDefaults(defineProps<ScrollAreaProps>(), { type: "hover" });
</script>

<template>
	<ScrollAreaRoot
		v-bind="props"
		data-slot="scroll-area"
		class="senly-scroll-area"
	>
		<ScrollAreaViewport
			data-slot="scroll-area-viewport"
			class="senly-scroll-area__viewport"
		>
			<slot />
		</ScrollAreaViewport>
		<ScrollAreaScrollbar
			orientation="vertical"
			class="senly-scroll-area__scrollbar"
		>
			<ScrollAreaThumb class="senly-scroll-area__thumb" />
		</ScrollAreaScrollbar>
		<ScrollAreaScrollbar
			orientation="horizontal"
			class="senly-scroll-area__scrollbar"
		>
			<ScrollAreaThumb class="senly-scroll-area__thumb" />
		</ScrollAreaScrollbar>
		<ScrollAreaCorner />
	</ScrollAreaRoot>
</template>
