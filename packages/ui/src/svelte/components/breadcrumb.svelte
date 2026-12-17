<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLElement> & { ref?: HTMLElement | null };

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<nav
	bind:this={ref}
	aria-label="breadcrumb"
	data-slot="breadcrumb"
	class={cn("senly-breadcrumb", className)}
	{...rest}
>
	{@render children?.()}
</nav>
