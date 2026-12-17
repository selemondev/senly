<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type InputGroupTextProps = HTMLAttributes<HTMLSpanElement> & {
		ref?: HTMLSpanElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: InputGroupTextProps = $props();
</script>

<span
	bind:this={ref}
	data-slot="input-group-text"
	class={cn("senly-input-group__text", className)}
	{...rest}>{@render children?.()}</span
>
