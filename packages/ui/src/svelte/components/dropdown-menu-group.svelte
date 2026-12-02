<script lang="ts">
	import type { DropdownMenu, WithoutChild } from "bits-ui";

	import MenuGroup from "./menu-group.svelte";

	let { ref = $bindable(null), ...rest }: WithoutChild<DropdownMenu.GroupProps> = $props();
</script>

<MenuGroup {...rest} part="dropdown-menu-group" bind:ref />
