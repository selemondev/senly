<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLDivElement> & { ref?: HTMLDivElement | null };

	let { class: className, ref = $bindable(null), children, ...rest }: Props =
		$props();
</script>

<div
	bind:this={ref}
	role="group"
	aria-roledescription="slide"
	data-slot="carousel-item"
	class={cn("senly-carousel__item", className)}
	{...rest}
>
	{@render children?.()}
</div>
