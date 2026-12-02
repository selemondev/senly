<script lang="ts">
	import type { DropdownMenu, WithoutChild } from "bits-ui";

	import type { MenuItemVariant } from "./menu-item.svelte";
	import MenuItem from "./menu-item.svelte";

	type Props = WithoutChild<DropdownMenu.ItemProps> & {
		variant?: MenuItemVariant;
	};

	let { ref = $bindable(null), ...rest }: Props = $props();
</script>

<MenuItem {...rest} part="dropdown-menu-item" bind:ref />
