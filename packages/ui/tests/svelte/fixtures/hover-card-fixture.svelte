<script lang="ts">
	import {
		HoverCard,
		HoverCardContent,
		HoverCardTrigger,
	} from "../../../src/svelte/hover-card.js";

	let { open = $bindable(false) }: { open?: boolean } = $props();
</script>

<HoverCard bind:open>
	<HoverCardTrigger href="#profile" delay={0} closeDelay={0}>Profile</HoverCardTrigger>
	<HoverCardContent>Body</HoverCardContent>
</HoverCard>
<output data-testid="open">{open}</output>
