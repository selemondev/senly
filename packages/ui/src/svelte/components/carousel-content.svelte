<script lang="ts">
	import emblaCarouselSvelte from "embla-carousel-svelte";
	import type { HTMLAttributes } from "svelte/elements";

	import { useCarousel } from "./carousel-context.svelte.js";
	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLDivElement> & { ref?: HTMLDivElement | null };

	let { class: className, ref = $bindable(null), children, ...rest }: Props =
		$props();

	const carousel = useCarousel();
</script>

<div
	use:emblaCarouselSvelte={{ options: carousel.options, plugins: [] }}
	onemblaInit={(event) => (carousel.api = event.detail)}
	data-slot="carousel-content"
	class="senly-carousel__viewport"
>
	<div
		bind:this={ref}
		class={cn(
			"senly-carousel__track",
			carousel.orientation === "vertical" && "senly-carousel__track--vertical",
			className,
		)}
		{...rest}
	>
		{@render children?.()}
	</div>
</div>
