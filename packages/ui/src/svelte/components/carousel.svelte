<script lang="ts">
	import type { EmblaCarouselType, EmblaOptionsType } from "embla-carousel";
	import type { HTMLAttributes } from "svelte/elements";

	import { CarouselState, setCarousel } from "./carousel-context.svelte.js";
	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLDivElement> & {
		orientation?: "horizontal" | "vertical";
		opts?: EmblaOptionsType;
		setApi?: (api: EmblaCarouselType | undefined) => void;
		ref?: HTMLDivElement | null;
	};

	let {
		orientation = "horizontal",
		opts,
		setApi,
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const carousel = new CarouselState(
		() => orientation,
		() => opts,
	);
	setCarousel(carousel);

	$effect(() => {
		const api = carousel.api;
		if (api && setApi) setApi(api);
	});

	$effect(() => {
		const api = carousel.api;
		if (!api) return;
		carousel.sync(api);
		api.on("reInit", carousel.sync);
		api.on("select", carousel.sync);
		return () => {
			api.off("select", carousel.sync);
			api.off("reInit", carousel.sync);
		};
	});
</script>

<div
	bind:this={ref}
	role="region"
	aria-roledescription="carousel"
	data-slot="carousel"
	data-orientation={orientation}
	class={cn("senly-carousel", className)}
	{...rest}
>
	{@render children?.()}
</div>
