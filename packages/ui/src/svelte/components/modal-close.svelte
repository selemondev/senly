<script lang="ts">
	import { Dialog } from "bits-ui";

	type Props = Dialog.CloseProps & { part: string };

	let {
		part,
		ref = $bindable(null),
		child: render,
		children,
		...rest
	}: Props = $props();
</script>

<Dialog.Close bind:ref {...rest}>
	{#snippet child({ props })}
		{const merged = $derived({ type: "button" as const, ...props, "data-slot": part })}
		{#if render}
			{@render render({ props: merged })}
		{:else}
			<button {...merged}>{@render children?.()}</button>
		{/if}
	{/snippet}
</Dialog.Close>
