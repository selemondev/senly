<script lang="ts" module>
	import type { HTMLTextareaAttributes } from "svelte/elements";

	export type TextareaProps = Omit<HTMLTextareaAttributes, "value"> & {
		value?: string | null;
		ref?: HTMLTextAreaElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";

	let {
		class: className,
		value = $bindable(),
		ref = $bindable(null),
		...rest
	}: TextareaProps = $props();
</script>

<textarea
	bind:this={ref}
	bind:value
	data-slot="textarea"
	class={cn("senly-textarea", className)}
	{...rest}
></textarea>
