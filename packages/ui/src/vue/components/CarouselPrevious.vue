<script setup lang="ts">
import { useCarousel } from "./carousel";

const { scrollPrev, canScrollPrev } = useCarousel();
</script>

<template>
	<button
		type="button"
		data-slot="carousel-previous"
		class="senly-carousel__button senly-carousel__button--prev"
		:disabled="!canScrollPrev"
		aria-label="Previous slide"
		@click="scrollPrev"
	>
		<slot>
			<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<path
					d="m10 4-4 4 4 4"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
				/>
			</svg>
		</slot>
	</button>
</template>
