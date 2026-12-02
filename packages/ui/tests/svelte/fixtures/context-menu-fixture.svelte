<script lang="ts">
	import {
		ContextMenu,
		ContextMenuContent,
		ContextMenuGroup,
		ContextMenuItem,
		ContextMenuLabel,
		ContextMenuSeparator,
		ContextMenuShortcut,
		ContextMenuTrigger,
	} from "../../../src/svelte/context-menu.js";

	let {
		open = $bindable(false),
		onCopy,
	}: { open?: boolean; onCopy?: () => void } = $props();
</script>

<ContextMenu bind:open>
	<ContextMenuTrigger>Area</ContextMenuTrigger>
	<ContextMenuContent>
		<ContextMenuLabel>L</ContextMenuLabel>
		<ContextMenuGroup>
			<ContextMenuItem onSelect={onCopy}>A<ContextMenuShortcut>K</ContextMenuShortcut></ContextMenuItem>
		</ContextMenuGroup>
		<ContextMenuSeparator />
		<ContextMenuItem variant="destructive">B</ContextMenuItem>
	</ContextMenuContent>
</ContextMenu>
<output data-testid="open">{open}</output>
