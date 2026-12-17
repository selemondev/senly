<script lang="ts">
	import type { DropdownMenu, WithoutChild } from "bits-ui";

	import MenuContent from "./menu-content.svelte";

	let {
		side = "bottom",
		align = "start",
		sideOffset = 6,
		ref = $bindable(null),
		...rest
	}: WithoutChild<DropdownMenu.ContentProps> = $props();
</script>

<MenuContent
	{...rest}
	kind="dropdown"
	part="dropdown-menu-content"
	{side}
	{align}
	{sideOffset}
	bind:ref
/>
