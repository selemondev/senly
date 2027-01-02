<script lang="ts">
	import type { EmblaCarouselType } from "embla-carousel";
	import emblaCarouselSvelte from "embla-carousel-svelte";
	import { fromAction } from "svelte/attachments";
	import type { HTMLAttributes } from "svelte/elements";

	import { useCarousel } from "./carousel-context.svelte.js";
	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLDivElement> & { ref?: HTMLDivElement | null };

	let { class: className, ref = $bindable(null), children, ...rest }: Props =
		$props();

	const carousel = useCarousel();
	const events = {
		onemblaInit(event: CustomEvent<EmblaCarouselType>) {
			carousel.api = event.detail;
		},
	};
</script>

<div
	{@attach fromAction(emblaCarouselSvelte, () => ({ options: carousel.options, plugins: [] }))}
	{...events}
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
