<script lang="ts" module>
	import type { HTMLLabelAttributes } from "svelte/elements";

	export type LabelProps = HTMLLabelAttributes & {
		ref?: HTMLLabelElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: LabelProps = $props();
</script>

<label
	bind:this={ref}
	data-slot="label"
	class={cn("senly-label", className)}
	{...rest}>{@render children?.()}</label
>
