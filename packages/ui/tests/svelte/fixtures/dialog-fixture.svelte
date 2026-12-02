<script lang="ts">
	import {
		Dialog,
		DialogClose,
		DialogContent,
		DialogDescription,
		DialogFooter,
		DialogHeader,
		DialogTitle,
		DialogTrigger,
	} from "../../../src/svelte/dialog.js";

	let {
		open = $bindable(false),
		showClose = true,
	}: { open?: boolean; showClose?: boolean } = $props();
</script>

<Dialog bind:open>
	<DialogTrigger class="consumer-class">Open</DialogTrigger>
	<DialogContent {showClose}>
		<DialogHeader>
			<DialogTitle>Confirm</DialogTitle>
			<DialogDescription>Are you sure?</DialogDescription>
		</DialogHeader>
		<DialogFooter><DialogClose>Cancel</DialogClose></DialogFooter>
	</DialogContent>
</Dialog>
<output data-testid="open">{open}</output>
