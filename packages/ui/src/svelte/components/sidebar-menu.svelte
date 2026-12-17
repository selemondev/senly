<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLUListElement> & { ref?: HTMLUListElement | null };

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<ul
	bind:this={ref}
	data-slot="sidebar-menu"
	class={cn("senly-sidebar__menu", className)}
	{...rest}
>
	{@render children?.()}
</ul>
