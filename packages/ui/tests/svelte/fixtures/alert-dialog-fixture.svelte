<script lang="ts">
	import {
		AlertDialog,
		AlertDialogClose,
		AlertDialogContent,
		AlertDialogDescription,
		AlertDialogFooter,
		AlertDialogHeader,
		AlertDialogTitle,
		AlertDialogTrigger,
	} from "../../../src/svelte/alert-dialog.js";

	let {
		open = $bindable(false),
	}: { open?: boolean } = $props();
</script>

<AlertDialog bind:open>
	<AlertDialogTrigger class="consumer-class">Open</AlertDialogTrigger>
	<AlertDialogContent>
		<AlertDialogHeader>
			<AlertDialogTitle>Confirm</AlertDialogTitle>
			<AlertDialogDescription>Are you sure?</AlertDialogDescription>
		</AlertDialogHeader>
		<AlertDialogFooter><AlertDialogClose>Cancel</AlertDialogClose></AlertDialogFooter>
	</AlertDialogContent>
</AlertDialog>
<output data-testid="open">{open}</output>
