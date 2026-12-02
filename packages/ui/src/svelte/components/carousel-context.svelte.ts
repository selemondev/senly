import type { EmblaCarouselType, EmblaOptionsType } from "embla-carousel";
import { getContext, setContext } from "svelte";

type Orientation = "horizontal" | "vertical";

const KEY = Symbol("senly-carousel");

export class CarouselState {
	api = $state<EmblaCarouselType | undefined>(undefined);
	canScrollPrev = $state(false);
	canScrollNext = $state(false);
	readonly #orientation: () => Orientation;
	readonly #opts: () => EmblaOptionsType | undefined;

	constructor(
		orientation: () => Orientation,
		opts: () => EmblaOptionsType | undefined,
	) {
		this.#orientation = orientation;
		this.#opts = opts;
	}

	get orientation(): Orientation {
		return this.#orientation();
	}

	get options(): EmblaOptionsType {
		return {
			...this.#opts(),
			axis: this.orientation === "horizontal" ? "x" : "y",
		};
	}

	scrollPrev = (): void => {
		this.api?.scrollPrev();
	};

	scrollNext = (): void => {
		this.api?.scrollNext();
	};

	sync = (embla: EmblaCarouselType): void => {
		this.canScrollPrev = embla.canScrollPrev();
		this.canScrollNext = embla.canScrollNext();
	};
}

export function setCarousel(state: CarouselState): void {
	setContext(KEY, state);
}

export function useCarousel(): CarouselState {
	const state = getContext<CarouselState | undefined>(KEY);
	if (!state) throw new Error("useCarousel must be used within a <Carousel>");
	return state;
}
