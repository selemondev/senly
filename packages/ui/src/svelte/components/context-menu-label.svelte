<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import MenuLabel from "./menu-label.svelte";

	let { children, ...props }: HTMLAttributes<HTMLDivElement> = $props();
</script>

<MenuLabel {...props} part="context-menu-label">{@render children?.()}</MenuLabel>
