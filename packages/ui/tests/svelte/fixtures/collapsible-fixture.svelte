<script lang="ts">
	import Collapsible from "../../../src/svelte/components/collapsible.svelte";
	import CollapsibleContent from "../../../src/svelte/components/collapsible-content.svelte";
	import CollapsibleTrigger from "../../../src/svelte/components/collapsible-trigger.svelte";

	let {
		open = $bindable(false),
		disabled = false,
		keepMounted = false,
	}: { open?: boolean; disabled?: boolean; keepMounted?: boolean } = $props();
</script>

<Collapsible bind:open {disabled}>
	<CollapsibleTrigger>Details</CollapsibleTrigger>
	<CollapsibleContent {keepMounted}>Body</CollapsibleContent>
</Collapsible>
<output data-testid="open">{String(open)}</output>
