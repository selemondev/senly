<script lang="ts" module>
	export type IconName = "check" | "spinner";
</script>

<script lang="ts">
	let { name }: { name: IconName } = $props();
</script>

<svg
	viewBox="0 0 16 16"
	fill="none"
	stroke="currentColor"
	stroke-width={name === "check" ? "2" : "1.5"}
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
>
	{#if name === "check"}
		<path d="M13 4.5 6.5 11 3.5 8" />
	{:else}
		<path d="M8 2a6 6 0 1 0 6 6" />
	{/if}
</svg>
