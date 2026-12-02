<script lang="ts">
	import {
		Popover,
		PopoverClose,
		PopoverContent,
		PopoverDescription,
		PopoverTitle,
		PopoverTrigger,
	} from "../../../src/svelte/popover.js";

	let { open = $bindable(false) }: { open?: boolean } = $props();
</script>

<Popover bind:open>
	<PopoverTrigger>Open</PopoverTrigger>
	<PopoverContent>
		<PopoverTitle>Title</PopoverTitle>
		<PopoverDescription>Details</PopoverDescription>
		<PopoverClose>Done</PopoverClose>
	</PopoverContent>
</Popover>
<output data-testid="open">{open}</output>
