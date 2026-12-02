<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type SeparatorProps = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
		orientation?: "horizontal" | "vertical";
		ref?: HTMLDivElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";

	let {
		class: className,
		orientation = "horizontal",
		ref = $bindable(null),
		...rest
	}: SeparatorProps = $props();
</script>

<div
	bind:this={ref}
	data-orientation={orientation}
	role="separator"
	aria-orientation={orientation}
	data-slot="separator"
	class={cn("senly-separator", className)}
	{...rest}
></div>
