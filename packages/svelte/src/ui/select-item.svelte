<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Select } from "bits-ui";
	import type { Snippet } from "svelte";

	import { cn } from "./cn.js";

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
				<span class="senly-select__item-indicator">
					<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
						<path
							d="M13 4.5 6.5 11 3.5 8"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
						/>
					</svg>
				</span>
			{/if}
			<div>{@render children?.()}</div>
		</div>
	{/snippet}
</Select.Item>
