<script lang="ts">
	import type { Menubar, WithoutChild } from "bits-ui";

	import MenuContent from "./menu-content.svelte";

	let {
		side = "bottom",
		align = "start",
		sideOffset = 6,
		ref = $bindable(null),
		...rest
	}: WithoutChild<Menubar.ContentProps> = $props();
</script>

<MenuContent
	{...rest}
	kind="menubar"
	part="menubar-content"
	{side}
	{align}
	{sideOffset}
	bind:ref
/>
