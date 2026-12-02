import type { EmblaCarouselType } from "embla-carousel";
import type { InjectionKey, Ref } from "vue";
import { inject } from "vue";

export type CarouselApi = EmblaCarouselType | undefined;

export interface CarouselContext {
	carouselRef: Ref<HTMLElement | undefined>;
	api: Ref<CarouselApi>;
	scrollPrev: () => void;
	scrollNext: () => void;
	canScrollPrev: Ref<boolean>;
	canScrollNext: Ref<boolean>;
	orientation: Ref<"horizontal" | "vertical">;
}

export const CAROUSEL_KEY: InjectionKey<CarouselContext> = Symbol("carousel");

export function useCarousel(): CarouselContext {
	const context = inject(CAROUSEL_KEY, null);
	if (!context) throw new Error("useCarousel must be used within a <Carousel>");
	return context;
}
