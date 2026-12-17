<script lang="ts">
	import InputGroup from "../../../src/svelte/components/input-group.svelte";
	import InputGroupAddon from "../../../src/svelte/components/input-group-addon.svelte";
	import InputGroupButton from "../../../src/svelte/components/input-group-button.svelte";
	import InputGroupInput from "../../../src/svelte/components/input-group-input.svelte";
	import InputGroupText from "../../../src/svelte/components/input-group-text.svelte";
	import InputGroupTextarea from "../../../src/svelte/components/input-group-textarea.svelte";

	let {
		textarea = false,
		onAddonClick,
	}: {
		textarea?: boolean;
		onAddonClick?: (event: MouseEvent) => void;
	} = $props();
</script>

<InputGroup>
	<InputGroupAddon onclick={onAddonClick}><InputGroupText>$</InputGroupText></InputGroupAddon>
	{#if textarea}
		<InputGroupTextarea aria-label="Message" />
	{:else}
		<InputGroupInput aria-label="Amount" placeholder="0.00" />
	{/if}
	<InputGroupAddon align="block-end"><InputGroupButton>Go</InputGroupButton></InputGroupAddon>
</InputGroup>
