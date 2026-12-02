<script lang="ts">
	import type { HTMLLiAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLLiAttributes & { ref?: HTMLLIElement | null };

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<li
	bind:this={ref}
	data-slot="breadcrumb-item"
	class={cn("senly-breadcrumb__item", className)}
	{...rest}
>
	{@render children?.()}
</li>
