<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLSpanElement> & { ref?: HTMLSpanElement | null };

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<span
	bind:this={ref}
	role="link"
	aria-disabled="true"
	aria-current="page"
	data-slot="breadcrumb-page"
	class={cn("senly-breadcrumb__page", className)}
	{...rest}
>
	{@render children?.()}
</span>
