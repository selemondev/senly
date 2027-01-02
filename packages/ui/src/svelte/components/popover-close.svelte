<script lang="ts">
	import { Popover } from "bits-ui";

	let {
		ref = $bindable(null),
		child: render,
		children,
		...rest
	}: Popover.CloseProps = $props();
</script>

<Popover.Close bind:ref {...rest}>
	{#snippet child({ props })}
		{const merged = $derived({ tabindex: 0, ...props, "data-slot": "popover-close" })}
		{#if render}
			{@render render({ props: merged })}
		{:else}
			<button {...merged}>{@render children?.()}</button>
		{/if}
	{/snippet}
</Popover.Close>
