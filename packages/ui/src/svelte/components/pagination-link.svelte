<script lang="ts">
	import type { HTMLAnchorAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAnchorAttributes & {
		isActive?: boolean;
		ref?: HTMLAnchorElement | null;
	};

	let {
		class: className,
		isActive = false,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<a
	bind:this={ref}
	aria-current={isActive ? "page" : undefined}
	data-slot="pagination-link"
	data-active={isActive ? "true" : undefined}
	class={cn(
		"senly-pagination__link",
		isActive && "senly-pagination__link--active",
		className,
	)}
	{...rest}
>
	{@render children?.()}
</a>
