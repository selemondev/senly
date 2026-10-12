<script lang="ts">
	import type { Snippet } from "svelte";
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";
	import type { ChartConfig, ChartSize } from "./types.js";

	type Props = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
		config: ChartConfig;
		ref?: HTMLDivElement | null;
		/** Receives the container's measured size, which is 0×0 until the first layout. */
		children: Snippet<[ChartSize]>;
	};

	let {
		config,
		class: className,
		style,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	let width = $state(0);
	let height = $state(0);

	const colorVars = $derived.by(() => {
		let vars = "";
		for (const [key, series] of Object.entries(config)) {
			if (series.color) vars += `--color-${key}: ${series.color};`;
		}
		return vars;
	});
</script>

<div
	bind:this={ref}
	data-slot="chart"
	class={cn("senly-chart", className)}
	style={style ? `${colorVars} ${style}` : colorVars || undefined}
	{...rest}
>
	<!-- Stands in for recharts' ResponsiveContainer: fills the chart, is measured, and anchors ChartTooltip. -->
	<div
		bind:clientWidth={width}
		bind:clientHeight={height}
		style="position: relative; width: 100%; height: 100%; min-width: 0;"
	>
		{@render children({ width, height })}
	</div>
</div>
