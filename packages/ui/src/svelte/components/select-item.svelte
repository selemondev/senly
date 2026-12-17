<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Select } from "bits-ui";
	import type { Snippet } from "svelte";

	import { cn } from "./cn.js";
	import Icon from "./icon.svelte";

	type Props = Omit<WithoutChild<Select.ItemProps>, "children"> & {
		children?: Snippet;
	};

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<Select.Item bind:ref {...rest}>
	{#snippet child({ props, selected })}
		<div
			{...props}
			data-slot="select-item"
			aria-selected={selected ? "true" : "false"}
			class={cn("senly-select__item", className)}
		>
			{#if selected}
				<span data-selected="" aria-hidden="true" class="senly-select__item-indicator"
					><Icon name="check" /></span
				>
			{/if}
			<div>{@render children?.()}</div>
		</div>
	{/snippet}
</Select.Item>
