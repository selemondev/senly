<script lang="ts">
	import { Tooltip } from "bits-ui";
	import type { Snippet } from "svelte";

	import { hasTooltipProvider, setTooltipOpen } from "./tooltip-context.js";
	import TooltipProvider from "./tooltip-provider.svelte";

	type Props = Omit<Tooltip.RootProps, "delayDuration" | "children"> & {
		delay?: number;
		children?: Snippet;
	};

	let {
		open = $bindable(false),
		delay,
		children,
		...rest
	}: Props = $props();

	const provided = hasTooltipProvider();

	setTooltipOpen(() => open);
</script>

{#snippet root()}
	<Tooltip.Root bind:open delayDuration={delay} {...rest}>
		{@render children?.()}
	</Tooltip.Root>
{/snippet}

{#if provided}
	{@render root()}
{:else}
	<TooltipProvider delay={600}>{@render root()}</TooltipProvider>
{/if}
