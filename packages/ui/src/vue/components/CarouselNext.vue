<script setup lang="ts">
import { useCarousel } from "./carousel";

const { scrollNext, canScrollNext } = useCarousel();
</script>

<template>
	<button
		type="button"
		data-slot="carousel-next"
		class="senly-carousel__button senly-carousel__button--next"
		:disabled="!canScrollNext"
		aria-label="Next slide"
		@click="scrollNext"
	>
		<slot>
			<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<path
					d="m6 4 4 4-4 4"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
				/>
			</svg>
		</slot>
	</button>
</template>
