<script lang="ts">
	import type { ContextMenu, WithoutChild } from "bits-ui";

	import MenuContent from "./menu-content.svelte";

	let {
		side = "bottom",
		align = "start",
		ref = $bindable(null),
		...rest
	}: WithoutChild<ContextMenu.ContentProps> = $props();
</script>

<MenuContent
	{...rest}
	kind="context"
	part="context-menu-content"
	{side}
	{align}
	bind:ref
/>
