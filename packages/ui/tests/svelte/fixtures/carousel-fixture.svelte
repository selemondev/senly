<script lang="ts">
	import type { EmblaCarouselType } from "embla-carousel";

	import Carousel from "../../../src/svelte/components/carousel.svelte";
	import CarouselContent from "../../../src/svelte/components/carousel-content.svelte";
	import CarouselItem from "../../../src/svelte/components/carousel-item.svelte";
	import CarouselNext from "../../../src/svelte/components/carousel-next.svelte";
	import CarouselPrevious from "../../../src/svelte/components/carousel-previous.svelte";

	let {
		orientation = "horizontal",
		setApi,
	}: {
		orientation?: "horizontal" | "vertical";
		setApi?: (api: EmblaCarouselType | undefined) => void;
	} = $props();
</script>

<Carousel {orientation} {setApi} aria-label="Plans">
	<CarouselContent>
		<CarouselItem>One</CarouselItem>
		<CarouselItem>Two</CarouselItem>
	</CarouselContent>
	<CarouselPrevious />
	<CarouselNext />
</Carousel>
