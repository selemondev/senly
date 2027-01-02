<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { ToggleGroup } from "bits-ui";

	import { cn } from "./cn.js";

	type Props = WithoutChild<ToggleGroup.ItemProps>;

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<ToggleGroup.Item bind:ref {...rest}>
	{#snippet child({ props, pressed })}
		{const { "data-orientation": _orientation, ...item } = $derived(props)}
		<button
			{...item}
			aria-disabled={item.disabled ? "true" : "false"}
			data-pressed={pressed ? "" : undefined}
			data-slot="toggle-group-item"
			class={cn("senly-toggle-group__item", className)}
		>
			{@render children?.({ pressed })}
		</button>
	{/snippet}
</ToggleGroup.Item>
