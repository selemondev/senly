<script lang="ts">
	import { cn } from "./cn.js";
	import type { TextareaProps } from "./textarea.svelte";
	import Textarea from "./textarea.svelte";

	let {
		class: className,
		value = $bindable(),
		ref = $bindable(null),
		...rest
	}: TextareaProps = $props();
</script>

<Textarea
	bind:ref
	bind:value
	data-slot="input-group-control"
	class={cn("senly-input-group__control", className)}
	{...rest}
/>
