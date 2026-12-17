<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type SidebarProps = HTMLAttributes<HTMLElement> & {
		side?: "left" | "right";
		collapsible?: "offcanvas" | "icon";
		ref?: HTMLElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";
	import { useSidebar } from "./sidebar-context.js";

	let {
		class: className,
		side = "left",
		collapsible = "offcanvas",
		ref = $bindable(null),
		children,
		...rest
	}: SidebarProps = $props();

	const sidebar = useSidebar();
</script>

<aside
	bind:this={ref}
	data-slot="sidebar"
	data-side={side}
	data-state={sidebar.open ? "expanded" : "collapsed"}
	data-collapsible={collapsible}
	class={cn("senly-sidebar", className)}
	inert={!sidebar.open && collapsible === "offcanvas"}
	{...rest}
>
	{@render children?.()}
</aside>
