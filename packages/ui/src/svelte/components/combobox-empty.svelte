<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";
	import { getCombobox } from "./combobox-state.svelte.js";

	type Props = HTMLAttributes<HTMLDivElement> & {
		ref?: HTMLDivElement | null;
	};

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const combobox = getCombobox();
</script>

<div
	bind:this={ref}
	role="status"
	aria-live="polite"
	aria-atomic="true"
	data-slot="combobox-empty"
	class={cn("senly-combobox__empty", className)}
	{...rest}
>
	{#if combobox.empty}{@render children?.()}{/if}
</div>
