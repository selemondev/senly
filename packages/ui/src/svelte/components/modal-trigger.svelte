<script lang="ts">
	import { Dialog } from "bits-ui";

	import { popupOpen } from "./popup-state.js";

	type Props = Dialog.TriggerProps & { part: string };

	let {
		part,
		ref = $bindable(null),
		child: render,
		children,
		...rest
	}: Props = $props();
</script>

<Dialog.Trigger bind:ref {...rest}>
	{#snippet child({ props })}
		{const merged = $derived({
			type: "button" as const,
			tabindex: 0,
			...props,
			"data-slot": part,
			"data-popup-open": popupOpen(props["data-state"]),
		})}
		{#if render}
			{@render render({ props: merged })}
		{:else}
			<button {...merged}>{@render children?.()}</button>
		{/if}
	{/snippet}
</Dialog.Trigger>
