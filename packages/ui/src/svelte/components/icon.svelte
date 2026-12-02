<script lang="ts" module>
	export type IconName =
		| "check"
		| "copy"
		| "x"
		| "spinner"
		| "success"
		| "error"
		| "warning"
		| "info";
</script>

<script lang="ts">
	import type { SVGAttributes } from "svelte/elements";

	let { name, ...rest }: { name: IconName } & SVGAttributes<SVGSVGElement> =
		$props();
</script>

<svg
	viewBox="0 0 16 16"
	fill="none"
	stroke="currentColor"
	stroke-width={name === "check" ? "2" : "1.5"}
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
	{...rest}
>
	{#if name === "check"}
		<path d="M13 4.5 6.5 11 3.5 8" />
	{:else if name === "copy"}
		<rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
		<path
			d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"
		/>
	{:else if name === "x"}
		<path d="M12 4 4 12M4 4l8 8" />
	{:else if name === "success"}
		<circle cx="8" cy="8" r="6.25" />
		<path d="m5.5 8 1.75 1.75L10.5 6.5" />
	{:else if name === "error"}
		<circle cx="8" cy="8" r="6.25" />
		<path d="M10 6 6 10M6 6l4 4" />
	{:else if name === "warning"}
		<path
			d="M7.13 2.5a1 1 0 0 1 1.74 0l5.5 9.5a1 1 0 0 1-.87 1.5H2.5a1 1 0 0 1-.87-1.5z"
		/>
		<path d="M8 6.25v3M8 11.25h.01" />
	{:else if name === "info"}
		<circle cx="8" cy="8" r="6.25" />
		<path d="M8 7.25V11M8 5h.01" />
	{:else}
		<path d="M8 2a6 6 0 1 0 6 6" />
	{/if}
</svg>
