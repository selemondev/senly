<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type AspectRatioProps = HTMLAttributes<HTMLDivElement> & {
		ratio?: number;
		ref?: HTMLDivElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";

	let {
		class: className,
		ratio = 1,
		style,
		ref = $bindable(null),
		children,
		...rest
	}: AspectRatioProps = $props();
</script>

<div
	bind:this={ref}
	data-slot="aspect-ratio"
	class={cn("senly-aspect-ratio", className)}
	style={`aspect-ratio: ${ratio};${style ? ` ${style}` : ""}`}
	{...rest}
>
	{@render children?.()}
</div>
