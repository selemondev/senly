<script lang="ts">
	import type { HTMLLiAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLLiAttributes & { ref?: HTMLLIElement | null };

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<li
	bind:this={ref}
	role="presentation"
	aria-hidden="true"
	data-slot="breadcrumb-separator"
	class={cn("senly-breadcrumb__separator", className)}
	{...rest}
>
	{#if children}
		{@render children()}
	{:else}
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d="m6 4 4 4-4 4"
				stroke="currentColor"
				stroke-width="1.5"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
		</svg>
	{/if}
</li>
