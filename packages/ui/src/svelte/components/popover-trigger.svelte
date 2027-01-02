<script lang="ts">
	import { Popover } from "bits-ui";

	import { popupOpen } from "./popup-state.js";

	let {
		ref = $bindable(null),
		child: render,
		children,
		...rest
	}: Popover.TriggerProps = $props();
</script>

<Popover.Trigger bind:ref {...rest}>
	{#snippet child({ props })}
		{const merged = $derived({
			type: "button" as const,
			tabindex: 0,
			...props,
			"data-slot": "popover-trigger",
			"data-popup-open": popupOpen(props["data-state"]),
		})}
		{#if render}
			{@render render({ props: merged })}
		{:else}
			<button {...merged}>{@render children?.()}</button>
		{/if}
	{/snippet}
</Popover.Trigger>
