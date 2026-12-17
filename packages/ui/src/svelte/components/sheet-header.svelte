<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	let {
		class: className,
		children,
		...rest
	}: HTMLAttributes<HTMLDivElement> = $props();
</script>

<div
	data-slot="sheet-header"
	{...rest}
	class={cn("senly-sheet__header", className)}
>
	{@render children?.()}
</div>
