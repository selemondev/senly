<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type SidebarGroupProps = HTMLAttributes<HTMLDivElement> & {
		pinned?: boolean;
		ref?: HTMLDivElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";

	let {
		class: className,
		pinned = false,
		ref = $bindable(null),
		children,
		...rest
	}: SidebarGroupProps = $props();
</script>

<div
	bind:this={ref}
	data-slot="sidebar-group"
	data-pinned={pinned ? "" : undefined}
	class={cn("senly-sidebar__group", className)}
	{...rest}
>
	{@render children?.()}
</div>
