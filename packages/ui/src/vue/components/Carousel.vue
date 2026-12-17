<script setup lang="ts">
import type { EmblaOptionsType } from "embla-carousel";
import emblaCarouselVue from "embla-carousel-vue";
import {
	computed,
	onBeforeUnmount,
	provide,
	shallowRef,
	toRef,
	watch,
} from "vue";

import type { CarouselApi } from "./carousel";
import { CAROUSEL_KEY } from "./carousel";

export interface CarouselProps {
	orientation?: "horizontal" | "vertical";
	opts?: EmblaOptionsType;
}

const props = withDefaults(defineProps<CarouselProps>(), {
	orientation: "horizontal",
});
const emit = defineEmits<{ "init-api": [api: CarouselApi] }>();

const options = computed<EmblaOptionsType>(() => ({
	...props.opts,
	axis: props.orientation === "horizontal" ? "x" : "y",
}));
const [carouselRef, api] = emblaCarouselVue(options);
const canScrollPrev = shallowRef(false);
const canScrollNext = shallowRef(false);

function onSelect(embla: NonNullable<CarouselApi>) {
	canScrollPrev.value = embla.canScrollPrev();
	canScrollNext.value = embla.canScrollNext();
}

watch(api, (embla, previous) => {
	previous?.off("reInit", onSelect).off("select", onSelect);
	if (!embla) return;
	emit("init-api", embla);
	onSelect(embla);
	embla.on("reInit", onSelect).on("select", onSelect);
});

onBeforeUnmount(() =>
	api.value?.off("reInit", onSelect).off("select", onSelect),
);

provide(CAROUSEL_KEY, {
	carouselRef,
	api,
	scrollPrev: () => api.value?.scrollPrev(),
	scrollNext: () => api.value?.scrollNext(),
	canScrollPrev,
	canScrollNext,
	orientation: toRef(props, "orientation"),
});
</script>

<template>
	<div
		role="region"
		aria-roledescription="carousel"
		data-slot="carousel"
		:data-orientation="orientation"
		class="senly-carousel"
	>
		<slot />
	</div>
</template>
