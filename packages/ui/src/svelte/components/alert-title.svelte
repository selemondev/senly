<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLDivElement> & { ref?: HTMLDivElement | null };

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<div
	bind:this={ref}
	data-slot="alert-title"
	class={cn("senly-alert__title", className)}
	{...rest}
>
	{@render children?.()}
</div>
