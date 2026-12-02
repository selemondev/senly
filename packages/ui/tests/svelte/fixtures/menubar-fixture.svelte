<script lang="ts">
	import {
		Menubar,
		MenubarContent,
		MenubarGroup,
		MenubarItem,
		MenubarLabel,
		MenubarMenu,
		MenubarSeparator,
		MenubarShortcut,
		MenubarTrigger,
	} from "../../../src/svelte/menubar.js";

	let { value = $bindable("") }: { value?: string } = $props();
</script>

<Menubar bind:value>
	<MenubarMenu value="file">
		<MenubarTrigger>File</MenubarTrigger>
		<MenubarContent>
			<MenubarLabel>L</MenubarLabel>
			<MenubarGroup>
				<MenubarItem>New<MenubarShortcut>K</MenubarShortcut></MenubarItem>
			</MenubarGroup>
			<MenubarSeparator />
			<MenubarItem variant="destructive">Del</MenubarItem>
		</MenubarContent>
	</MenubarMenu>
	<MenubarMenu value="edit">
		<MenubarTrigger>Edit</MenubarTrigger>
		<MenubarContent><MenubarItem>Undo</MenubarItem></MenubarContent>
	</MenubarMenu>
</Menubar>
<output data-testid="value">{value}</output>
