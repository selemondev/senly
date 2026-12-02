<script setup lang="ts">
import type { ComponentPublicInstance } from "vue";

import { useCarousel } from "./carousel";

defineOptions({ inheritAttrs: false });
const { carouselRef, orientation } = useCarousel();

function setViewport(element: Element | ComponentPublicInstance | null) {
	carouselRef.value = element instanceof HTMLElement ? element : undefined;
}
</script>

<template>
	<div
		:ref="setViewport"
		data-slot="carousel-content"
		class="senly-carousel__viewport"
	>
		<div
			:class="[
				'senly-carousel__track',
				orientation === 'vertical' && 'senly-carousel__track--vertical',
			]"
			v-bind="$attrs"
		>
			<slot />
		</div>
	</div>
</template>
