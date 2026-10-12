<script lang="ts" module>
	import type {
		UsageChartDatum,
		UsageChartRange,
		UsageChartSeries,
	} from "@senly/billing-core/chart";
	import type { HTMLAttributes } from "svelte/elements";

	import type { RenderableNode } from "../../internal/RenderNode.svelte";

	export type { UsageChartDatum, UsageChartRange, UsageChartSeries };

	export type UsageChartProps = Omit<HTMLAttributes<HTMLElement>, "title" | "children"> & {
		title: string;
		description?: string;
		data: UsageChartDatum[];
		series: UsageChartSeries[];
		type?: "area" | "bar";
		total?: RenderableNode;
		totalLabel?: string;
		ranges?: UsageChartRange[];
		defaultRange?: string;
		range?: string;
		onRangeChange?: (value: string) => void;
		rangeLabel?: string;
		formatValue?: (value: number) => string;
		emptyLabel?: string;
	};
</script>

<script lang="ts">
	import {
		isReducedMotion,
		safeKey,
		seriesColor,
		USAGE_CHART_DEFAULTS,
		watchReducedMotion,
	} from "@senly/billing-core/chart";

	import RenderNode from "../../internal/RenderNode.svelte";
	import ChartContainer from "../../ui/chart-container.svelte";
	import { cn } from "../../ui/cn.js";
	import ToggleGroup from "../../ui/toggle-group.svelte";
	import ToggleGroupItem from "../../ui/toggle-group-item.svelte";
	import type { ChartConfig } from "../../ui/types.js";
	import AnimatedNumber from "../portal/AnimatedNumber.svelte";
	import UsageChartPlot from "./UsageChartPlot.svelte";

	let {
		title,
		description,
		data,
		series,
		type = "area",
		total,
		totalLabel = USAGE_CHART_DEFAULTS.totalLabel,
		ranges,
		defaultRange,
		range = $bindable(defaultRange ?? ranges?.[0]?.value),
		onRangeChange,
		rangeLabel = USAGE_CHART_DEFAULTS.rangeLabel,
		formatValue = (value: number) => value.toLocaleString(),
		emptyLabel = USAGE_CHART_DEFAULTS.emptyLabel,
		class: className,
		...rest
	}: UsageChartProps = $props();

	const headingId = $props.id();
	let reducedMotion = $state(isReducedMotion());

	$effect(() =>
		watchReducedMotion((reduced) => {
			reducedMotion = reduced;
		}),
	);

	const config = $derived.by(() => {
		const next: ChartConfig = {};
		series.forEach((item, index) => {
			next[safeKey(item.key)] = { label: item.label, color: seriesColor(item, index) };
		});
		return next;
	});

	function selectRange(next: string[]) {
		const value = next[0];
		// Single-select toggle groups emit [] when the pressed item is clicked again.
		if (value === undefined || value === range) return;
		range = value;
		onRangeChange?.(value);
	}
</script>

<section aria-labelledby={headingId} class={cn("senly-usage-chart", className)} {...rest}>
	<header class="senly-usage-chart__header">
		<div class="senly-usage-chart__heading">
			<h3 id={headingId} class="senly-usage-chart__title">{title}</h3>
			{#if description}
				<p class="senly-usage-chart__description">{description}</p>
			{/if}
		</div>
		{#if ranges && ranges.length > 0}
			<ToggleGroup
				aria-label={rangeLabel}
				class="senly-usage-chart__ranges"
				bind:value={() => (range === undefined ? [] : [range]), selectRange}
			>
				{#each ranges as item (item.value)}
					<ToggleGroupItem value={item.value} class="senly-usage-chart__range">{item.label}</ToggleGroupItem>
				{/each}
			</ToggleGroup>
		{/if}
	</header>
	{#if total !== undefined}
		<div class="senly-usage-chart__total">
			<span class="senly-usage-chart__total-label">{totalLabel}</span>
			<span class="senly-usage-chart__total-value"
				>{#if typeof total === "number"}<AnimatedNumber value={total} />{:else}<RenderNode
						node={total}
					/>{/if}</span
			>
		</div>
	{/if}
	{#if series.length > 1}
		<ul class="senly-usage-chart__legend">
			{#each series as item (item.key)}
				<li class="senly-usage-chart__legend-item">
					<!-- The --color-* variables live on the chart container, which this legend sits outside of. -->
					<span
						aria-hidden="true"
						class="senly-usage-chart__swatch"
						style:background={config[safeKey(item.key)]?.color}
					></span>{item.label}
				</li>
			{/each}
		</ul>
	{/if}
	<div class="senly-usage-chart__plot">
		{#if data.length === 0}
			<p class="senly-usage-chart__empty">{emptyLabel}</p>
		{:else}
			<ChartContainer {config} role="img" aria-label={title}>
				{#snippet children({ width, height })}
					{#if width > 0 && height > 0}
						<UsageChartPlot
							instanceId={headingId}
							{data}
							{series}
							{type}
							{width}
							{height}
							{formatValue}
							{reducedMotion}
						/>
					{/if}
				{/snippet}
			</ChartContainer>
		{/if}
	</div>
</section>
