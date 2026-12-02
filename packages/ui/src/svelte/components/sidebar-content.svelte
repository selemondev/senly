<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type SidebarContentProps = HTMLAttributes<HTMLDivElement> & {
		density?: "default" | "compact";
		ref?: HTMLDivElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";

	let {
		class: className,
		density = "default",
		ref = $bindable(null),
		children,
		...rest
	}: SidebarContentProps = $props();
</script>

<div
	bind:this={ref}
	data-slot="sidebar-content"
	data-density={density === "compact" ? "compact" : undefined}
	class={cn("senly-sidebar__content", className)}
	{...rest}
>
	{@render children?.()}
</div>
