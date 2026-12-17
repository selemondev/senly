<script lang="ts">
	import {
		DropdownMenu,
		DropdownMenuCheckboxItem,
		DropdownMenuContent,
		DropdownMenuGroup,
		DropdownMenuItem,
		DropdownMenuLabel,
		DropdownMenuRadioGroup,
		DropdownMenuRadioItem,
		DropdownMenuSeparator,
		DropdownMenuShortcut,
		DropdownMenuTrigger,
	} from "../../../src/svelte/dropdown-menu.js";

	let {
		open = $bindable(false),
		checked = $bindable(true),
		radio = $bindable("a"),
		onEdit,
	}: {
		open?: boolean;
		checked?: boolean;
		radio?: string;
		onEdit?: () => void;
	} = $props();
</script>

<DropdownMenu bind:open>
	<DropdownMenuTrigger>Open</DropdownMenuTrigger>
	<DropdownMenuContent>
		<DropdownMenuLabel>L</DropdownMenuLabel>
		<DropdownMenuGroup>
			<DropdownMenuItem onSelect={onEdit}>A<DropdownMenuShortcut>K</DropdownMenuShortcut></DropdownMenuItem>
			<DropdownMenuItem variant="destructive" disabled>B</DropdownMenuItem>
		</DropdownMenuGroup>
		<DropdownMenuSeparator />
		<DropdownMenuCheckboxItem bind:checked>Chk</DropdownMenuCheckboxItem>
		<DropdownMenuCheckboxItem>Unchk</DropdownMenuCheckboxItem>
		<DropdownMenuRadioGroup bind:value={radio}>
			<DropdownMenuRadioItem value="a">RA</DropdownMenuRadioItem>
			<DropdownMenuRadioItem value="b">RB</DropdownMenuRadioItem>
		</DropdownMenuRadioGroup>
	</DropdownMenuContent>
</DropdownMenu>
<output data-testid="state">{open}|{checked}|{radio}</output>
