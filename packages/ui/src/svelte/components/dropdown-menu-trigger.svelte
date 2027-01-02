<script lang="ts">
	import { DropdownMenu } from "bits-ui";

	import { popupOpen } from "./popup-state.js";

	let {
		ref = $bindable(null),
		child: render,
		children,
		...rest
	}: DropdownMenu.TriggerProps = $props();
</script>

<DropdownMenu.Trigger bind:ref {...rest}>
	{#snippet child({ props })}
		{const open = $derived(popupOpen(props["data-state"]))}
		{const merged = $derived({
			type: "button" as const,
			tabindex: 0,
			...props,
			"data-slot": "dropdown-menu-trigger",
			"data-popup-open": open,
			"data-pressed": open,
		})}
		{#if render}
			{@render render({ props: merged })}
		{:else}
			<button {...merged}>{@render children?.()}</button>
		{/if}
	{/snippet}
</DropdownMenu.Trigger>
