<script lang="ts">
	import type { HTMLAnchorAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAnchorAttributes & { ref?: HTMLAnchorElement | null };

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<a
	bind:this={ref}
	data-slot="breadcrumb-link"
	class={cn("senly-breadcrumb__link", className)}
	{...rest}
>
	{@render children?.()}
</a>
