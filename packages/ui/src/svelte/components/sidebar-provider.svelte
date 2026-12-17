<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type SidebarProviderProps = HTMLAttributes<HTMLDivElement> & {
		open?: boolean;
		onOpenChange?: (open: boolean) => void;
		ref?: HTMLDivElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";
	import { setSidebar } from "./sidebar-context.js";

	let {
		class: className,
		open = $bindable(true),
		onOpenChange,
		ref = $bindable(null),
		children,
		...rest
	}: SidebarProviderProps = $props();

	function setOpen(next: boolean) {
		open = next;
		onOpenChange?.(next);
	}

	setSidebar({
		get open() {
			return open;
		},
		setOpen,
		toggle: () => setOpen(!open),
	});
</script>

<div
	bind:this={ref}
	data-slot="sidebar-provider"
	data-state={open ? "expanded" : "collapsed"}
	class={cn("senly-sidebar-provider", className)}
	{...rest}
>
	{@render children?.()}
</div>
