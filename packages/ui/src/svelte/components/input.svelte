<script lang="ts" module>
	import type { HTMLInputAttributes } from "svelte/elements";

	export type InputProps = Omit<HTMLInputAttributes, "value"> & {
		value?: string | number | null;
		ref?: HTMLInputElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";

	let {
		class: className,
		type = "text",
		value = $bindable(),
		ref = $bindable(null),
		...rest
	}: InputProps = $props();
</script>

<input
	bind:this={ref}
	bind:value
	{type}
	data-slot="input"
	class={cn("senly-input", className)}
	{...rest}
/>
