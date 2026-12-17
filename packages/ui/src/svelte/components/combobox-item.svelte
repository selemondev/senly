<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Combobox } from "bits-ui";
	import type { Snippet } from "svelte";

	import { cn } from "./cn.js";
	import Icon from "./icon.svelte";

	type Props = Omit<WithoutChild<Combobox.ItemProps>, "children"> & {
		children?: Snippet;
	};

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<Combobox.Item bind:ref {...rest}>
	{#snippet child({ props, selected })}
		<div {...props} data-slot="combobox-item" class={cn("senly-select__item", className)}>
			{#if selected}
				<span data-selected="" aria-hidden="true" class="senly-select__item-indicator"
					><Icon name="check" /></span
				>
			{/if}
			{@render children?.()}
		</div>
	{/snippet}
</Combobox.Item>
