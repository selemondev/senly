<script lang="ts">
	import {
		Drawer,
		DrawerClose,
		DrawerContent,
		DrawerDescription,
		DrawerFooter,
		DrawerHeader,
		DrawerTitle,
		DrawerTrigger,
	} from "../../../src/svelte/drawer.js";

	let {
		open = $bindable(false),
	}: { open?: boolean } = $props();
</script>

<Drawer bind:open>
	<DrawerTrigger class="consumer-class">Open</DrawerTrigger>
	<DrawerContent>
		<DrawerHeader>
			<DrawerTitle>Confirm</DrawerTitle>
			<DrawerDescription>Are you sure?</DrawerDescription>
		</DrawerHeader>
		<DrawerFooter><DrawerClose>Cancel</DrawerClose></DrawerFooter>
	</DrawerContent>
</Drawer>
<output data-testid="open">{open}</output>
