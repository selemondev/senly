<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import MenuLabel from "./menu-label.svelte";

	let props: HTMLAttributes<HTMLDivElement> = $props();
</script>

<MenuLabel {...props} part="menubar-label" />
