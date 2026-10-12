<script lang="ts" module>
	import type { Snippet } from "svelte";

	export type RenderableNode = string | number | Snippet;
</script>

<script lang="ts">
	let { node }: { node: RenderableNode | null | undefined } = $props();
</script>

{#if typeof node === "function"}{@render node()}{:else if node !== null && node !== undefined}{node}{/if}
