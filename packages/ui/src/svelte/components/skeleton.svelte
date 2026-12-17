<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type SkeletonProps = HTMLAttributes<HTMLDivElement> & { ref?: HTMLDivElement | null };
</script>

<script lang="ts">
	import { cn } from "./cn.js";

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: SkeletonProps = $props();
</script>

<div
	bind:this={ref}
	data-slot="skeleton"
	class={cn("senly-skeleton", className)}
	{...rest}
>
	{@render children?.()}
</div>
