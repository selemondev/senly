<script lang="ts">
	import { ContextMenu } from "bits-ui";

	import { popupOpen } from "./popup-state.js";

	let {
		ref = $bindable(null),
		child: render,
		children,
		...rest
	}: ContextMenu.TriggerProps = $props();
</script>

<ContextMenu.Trigger bind:ref {...rest}>
	{#snippet child({ props })}
		{const open = $derived(popupOpen(props["data-state"]))}
		{const merged = $derived({
			...props,
			tabindex: rest.tabindex,
			"data-slot": "context-menu-trigger",
			"data-popup-open": open,
			"data-pressed": open,
		})}
		{#if render}
			{@render render({ props: merged })}
		{:else}
			<div {...merged}>{@render children?.()}</div>
		{/if}
	{/snippet}
</ContextMenu.Trigger>
