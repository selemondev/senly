<script lang="ts">
	import type { Snippet } from "svelte";

	interface Props {
		/** Places the legend along the top or bottom edge of the chart container. */
		verticalAlign?: "top" | "bottom";
		children?: Snippet;
	}

	let { verticalAlign = "bottom", children }: Props = $props();
</script>

<div
	data-slot="chart-legend"
	style:position="absolute"
	style:left="0"
	style:right="0"
	style:top={verticalAlign === "top" ? "0" : undefined}
	style:bottom={verticalAlign === "bottom" ? "0" : undefined}
>
	{@render children?.()}
</div>
