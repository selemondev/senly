<script lang="ts">
	import type { HTMLOlAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLOlAttributes & { ref?: HTMLOListElement | null };

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<ol
	bind:this={ref}
	data-slot="breadcrumb-list"
	class={cn("senly-breadcrumb__list", className)}
	{...rest}
>
	{@render children?.()}
</ol>
