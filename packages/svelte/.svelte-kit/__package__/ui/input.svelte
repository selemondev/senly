<script lang="ts">
	import type { HTMLInputAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = Omit<HTMLInputAttributes, "value"> & {
		value?: string | number | null;
		ref?: HTMLInputElement | null;
	};

	let {
		class: className,
		type = "text",
		value = $bindable(),
		ref = $bindable(null),
		...rest
	}: Props = $props();
</script>

<input
	bind:this={ref}
	bind:value
	{type}
	data-slot="input"
	class={cn("senly-input", className)}
	{...rest}
/>
