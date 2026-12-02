<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import MenuShortcut from "./menu-shortcut.svelte";

	let props: HTMLAttributes<HTMLSpanElement> = $props();
</script>

<MenuShortcut {...props} part="dropdown-menu-shortcut" />
