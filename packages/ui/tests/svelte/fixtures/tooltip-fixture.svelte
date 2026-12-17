<script lang="ts">
	import {
		Tooltip,
		TooltipContent,
		TooltipProvider,
		TooltipTrigger,
	} from "../../../src/svelte/tooltip.js";

	let {
		open = $bindable(false),
		provider = true,
		delay = 0,
	}: { open?: boolean; provider?: boolean; delay?: number } = $props();
</script>

{#snippet tip()}
	<Tooltip bind:open>
		<TooltipTrigger>Open</TooltipTrigger>
		<TooltipContent>Tip</TooltipContent>
	</Tooltip>
{/snippet}

{#if provider}
	<TooltipProvider {delay}>{@render tip()}</TooltipProvider>
{:else}
	{@render tip()}
{/if}
<output data-testid="open">{open}</output>
