<script lang="ts">
	import type { DropdownMenu, WithoutChild } from "bits-ui";

	import MenuSeparator from "./menu-separator.svelte";

	let { ref = $bindable(null), ...rest }: WithoutChild<DropdownMenu.SeparatorProps> = $props();
</script>

<MenuSeparator {...rest} part="dropdown-menu-separator" bind:ref />
