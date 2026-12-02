<script lang="ts">
	import type { Snippet } from "svelte";
	import type { HTMLAttributes } from "svelte/elements";

	import { getCombobox } from "./combobox-state.svelte.js";
	import type { SelectItemData } from "./types.js";

	type Props = HTMLAttributes<HTMLDivElement> & {
		/** Renders each item of Combobox `items` that matches the typed text. */
		item?: Snippet<[SelectItemData]>;
		ref?: HTMLDivElement | null;
	};

	let { ref = $bindable(null), item, children, ...rest }: Props = $props();

	const combobox = getCombobox();
</script>

<div
	bind:this={ref}
	role="listbox"
	tabindex={-1}
	id={combobox.listId}
	data-slot="combobox-list"
	{...rest}
>
	{#if item}
		{#each combobox.filtered as data (data.value)}
			{@render item(data)}
		{/each}
	{/if}
	{@render children?.()}
</div>
