<script lang="ts">
	import type { HTMLButtonAttributes } from "svelte/elements";

	import { useCarousel } from "./carousel-context.svelte.js";
	import { cn } from "./cn.js";

	type Props = Omit<HTMLButtonAttributes, "children"> & {
		ref?: HTMLButtonElement | null;
	};

	let { class: className, ref = $bindable(null), ...rest }: Props = $props();

	const carousel = useCarousel();
</script>

<button
	bind:this={ref}
	type="button"
	data-slot="carousel-previous"
	class={cn("senly-carousel__button", "senly-carousel__button--prev", className)}
	disabled={!carousel.canScrollPrev}
	onclick={carousel.scrollPrev}
	aria-label="Previous slide"
	{...rest}
	><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"
		><path
			d="m10 4-4 4 4 4"
			stroke="currentColor"
			stroke-width="1.5"
			stroke-linecap="round"
			stroke-linejoin="round"
		/></svg
	></button
>
