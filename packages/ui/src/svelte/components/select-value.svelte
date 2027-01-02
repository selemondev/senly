<script lang="ts">
	import { Select } from "bits-ui";
	import type { Snippet } from "svelte";

	type Props = Omit<Select.ValueProps, "child" | "children"> & {
		/** Renders the selected value; receives "" when nothing is selected. */
		children?: Snippet<[string]>;
	};

	let { ref = $bindable(null), placeholder, children, ...rest }: Props =
		$props();
</script>

<Select.Value bind:ref {placeholder} {...rest}>
	{#snippet child({ props, selection })}
		{const selected = $derived(selection.type === "single" ? selection.selected : undefined)}
		<span {...props} data-slot="select-value">
			{#if children}
				{@render children(selected?.value ?? "")}
			{:else}
				{selected?.label ?? placeholder ?? ""}
			{/if}
		</span>
	{/snippet}
</Select.Value>
