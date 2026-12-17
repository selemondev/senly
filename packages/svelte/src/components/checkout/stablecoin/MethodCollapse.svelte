<script lang="ts" module>
	const METHOD_COLLAPSE_MS = 400;
</script>

<script lang="ts">
	import type { Snippet } from "svelte";
	import { untrack } from "svelte";

	let { open, children }: { open: boolean; children: Snippet } = $props();
	let mounted = $state(untrack(() => open));
	let expanded = $state(untrack(() => open));

	$effect(() => {
		if (open) {
			mounted = true;
			const frame = requestAnimationFrame(() => (expanded = true));
			return () => cancelAnimationFrame(frame);
		}
		expanded = false;
		const timer = window.setTimeout(() => (mounted = false), METHOD_COLLAPSE_MS);
		return () => window.clearTimeout(timer);
	});
</script>

{#if open || mounted}<div
		class="senly-checkout__collapse"
		data-open={expanded ? "" : undefined}
		inert={!open}
		><div class="senly-checkout__collapse-inner">{@render children()}</div></div
	>{/if}
