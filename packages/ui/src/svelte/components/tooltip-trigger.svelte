<script lang="ts">
	import { Tooltip } from "bits-ui";

	import { getTooltipOpen } from "./tooltip-context.js";

	let {
		ref = $bindable(null),
		child: render,
		children,
		...rest
	}: Tooltip.TriggerProps = $props();

	const open = getTooltipOpen();
</script>

<Tooltip.Trigger bind:ref {...rest}>
	{#snippet child({ props })}
		{const merged = $derived({
			type: "button" as const,
			...props,
			"data-slot": "tooltip-trigger",
			"data-popup-open": open() ? "" : undefined,
		})}
		{#if render}
			{@render render({ props: merged })}
		{:else}
			<button {...merged}>{@render children?.()}</button>
		{/if}
	{/snippet}
</Tooltip.Trigger>
