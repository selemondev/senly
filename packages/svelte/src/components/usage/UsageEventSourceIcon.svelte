<script lang="ts">
	import type { UsageEventSourceKind } from "@senly/billing-core";

	let { kind }: { kind: UsageEventSourceKind } = $props();
</script>

<svg
	class="senly-usage-events__source-icon"
	viewBox="0 0 16 16"
	fill="none"
	stroke="currentColor"
	stroke-width="1.25"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
>
	{#if kind === "api"}
		<circle cx="5.5" cy="10.5" r="2.5" />
		<path d="m7.3 8.7 5.2-5.2M10.5 5.5l1.5 1.5M12 4l1 1" />
	{:else if kind === "dashboard"}
		<rect x="2" y="3" width="12" height="8.5" rx="1.5" />
		<path d="M5.5 13.5h5M8 11.5v2" />
	{:else if kind === "webhook"}
		<path d="M6.2 4.6a2.4 2.4 0 1 1 3.7 2l1.6 2.9" />
		<path d="M4.1 8.4 2.6 11a2.4 2.4 0 1 0 4.2 2.2h3.3" />
		<path d="M12.6 13.2a2.4 2.4 0 1 0-1.1-4.5" />
	{:else}
		<circle cx="8" cy="8" r="2" />
		<path
			d="M8 2v1.5M8 12.5V14M2 8h1.5M12.5 8H14M3.8 3.8l1 1M11.2 11.2l1 1M3.8 12.2l1-1M11.2 4.8l1-1"
		/>
	{/if}
</svg>
