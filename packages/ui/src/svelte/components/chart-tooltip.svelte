<script lang="ts">
	import type { Snippet } from "svelte";

	import { tooltipPosition } from "./tooltip-position.js";
	import type { ChartSize } from "./types.js";

	interface Props {
		active?: boolean;
		/** Anchor point inside the chart container, in pixels. */
		x: number;
		y: number;
		/** The container size from ChartContainer; the tooltip flips to stay inside it. */
		bounds: ChartSize;
		offset?: number;
		children?: Snippet;
	}

	let {
		active = false,
		x,
		y,
		bounds,
		offset = 10,
		children,
	}: Props = $props();

	let width = $state(0);
	let height = $state(0);

	const translateX = $derived(tooltipPosition(x, width, bounds.width, offset));
	const translateY = $derived(
		tooltipPosition(y, height, bounds.height, offset),
	);
</script>

{#if active}
	<div
		bind:clientWidth={width}
		bind:clientHeight={height}
		data-slot="chart-tooltip"
		style:position="absolute"
		style:top="0"
		style:left="0"
		style:pointer-events="none"
		style:transform="translate({translateX}px, {translateY}px)"
	>
		{@render children?.()}
	</div>
{/if}
