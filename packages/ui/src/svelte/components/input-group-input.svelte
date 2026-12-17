<script lang="ts">
	import { cn } from "./cn.js";
	import type { InputProps } from "./input.svelte";
	import Input from "./input.svelte";

	let {
		class: className,
		value = $bindable(),
		ref = $bindable(null),
		...rest
	}: InputProps = $props();
</script>

<Input
	bind:ref
	bind:value
	data-slot="input-group-control"
	class={cn("senly-input-group__control", className)}
	{...rest}
/>
