/// <reference path="../styles.d.ts" />
import "../components/carousel.css";
import type { ComponentProps } from "svelte";

import type CarouselComponent from "./components/carousel.svelte";

export { default as Carousel } from "./components/carousel.svelte";
export { default as CarouselContent } from "./components/carousel-content.svelte";
export { useCarousel } from "./components/carousel-context.svelte.js";
export type { CarouselState } from "./components/carousel-context.svelte.js";
export { default as CarouselItem } from "./components/carousel-item.svelte";
export { default as CarouselNext } from "./components/carousel-next.svelte";
export { default as CarouselPrevious } from "./components/carousel-previous.svelte";

export type CarouselProps = ComponentProps<typeof CarouselComponent>;
