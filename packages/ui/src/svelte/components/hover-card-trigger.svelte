<script lang="ts">
	import { LinkPreview } from "bits-ui";

	import { getHoverCardDelays } from "./hover-card-delays.svelte.js";
	import { popupOpen } from "./popup-state.js";

	type Props = LinkPreview.TriggerProps & {
		/** Milliseconds the pointer rests on the link before the card opens. */
		delay?: number;
		/** Milliseconds after the pointer leaves before the card closes. */
		closeDelay?: number;
	};

	let {
		delay = 600,
		closeDelay = 300,
		ref = $bindable(null),
		child: render,
		children,
		...rest
	}: Props = $props();

	const delays = getHoverCardDelays();

	$effect.pre(() => {
		delays.open = delay;
		delays.close = closeDelay;
	});
</script>

<LinkPreview.Trigger bind:ref {...rest}>
	{#snippet child({ props })}
		{const merged = $derived({
			...props,
			role: undefined,
			"aria-haspopup": undefined,
			"aria-expanded": undefined,
			"data-slot": "hover-card-trigger",
			"data-popup-open": popupOpen(props["data-state"]),
		})}
		{#if render}
			{@render render({ props: merged })}
		{:else}
			<a {...merged}>{@render children?.()}</a>
		{/if}
	{/snippet}
</LinkPreview.Trigger>
