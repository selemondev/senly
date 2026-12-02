<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type InputGroupProps = HTMLAttributes<HTMLDivElement> & {
		ref?: HTMLDivElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: InputGroupProps = $props();
</script>

<div
	bind:this={ref}
	role="group"
	data-slot="input-group"
	class={cn("senly-input-group", className)}
	{...rest}
>
	{@render children?.()}
</div>
