<script lang="ts">
	import {
		Sheet,
		SheetClose,
		SheetContent,
		SheetDescription,
		SheetFooter,
		SheetHeader,
		SheetTitle,
		SheetTrigger,
	} from "../../../src/svelte/sheet.js";

	let {
		open = $bindable(false),
		side = "right",
	}: { open?: boolean; side?: "top" | "right" | "bottom" | "left" } = $props();
</script>

<Sheet bind:open>
	<SheetTrigger class="consumer-class">Open</SheetTrigger>
	<SheetContent {side}>
		<SheetHeader>
			<SheetTitle>Confirm</SheetTitle>
			<SheetDescription>Are you sure?</SheetDescription>
		</SheetHeader>
		<SheetFooter><SheetClose>Cancel</SheetClose></SheetFooter>
	</SheetContent>
</Sheet>
<output data-testid="open">{open}</output>
