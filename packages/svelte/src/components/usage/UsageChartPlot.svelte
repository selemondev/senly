<script lang="ts">
	import {
		computeUsageChartGeometry,
		createCanvasTextMeasurer,
		easeUsageChart,
		roundedRectPath,
		tooltipPosition,
		USAGE_CHART_ANIMATION,
		USAGE_CHART_LAYOUT,
		usageChartFrame,
		type UsageChartFrame,
		usageChartFrameOf,
		usageChartGradientId,
		type UsageChartDatum,
		type UsageChartSeries,
		type UsageChartType,
	} from "@senly/billing-core/chart";
	import { untrack } from "svelte";

	import ChartTooltipContent from "../../ui/chart-tooltip-content.svelte";

	let {
		instanceId,
		data,
		series,
		type,
		width,
		height,
		formatValue,
		reducedMotion,
	}: {
		instanceId: string;
		data: UsageChartDatum[];
		series: UsageChartSeries[];
		type: UsageChartType;
		width: number;
		height: number;
		formatValue: (value: number) => string;
		reducedMotion: boolean;
	} = $props();

	const layout = USAGE_CHART_LAYOUT;

	let surface = $state<SVGSVGElement | null>(null);
	let measureText = $state<((text: string) => number) | undefined>();
	let hoverIndex = $state<number | null>(null);
	let pointerY = $state<number | null>(null);
	// Recharts' accessibility layer keeps the keyboard index across blur and Enter; only `keyboardActive` toggles.
	let keyboardIndex = $state<number | null>(null);
	let keyboardActive = $state(false);
	let pointerPressed = false;
	let frame = $state<UsageChartFrame | null>(null);

	const geometry = $derived(
		computeUsageChartGeometry({ data, series, type, width, height, formatValue, measureText }),
	);
	const activeIndex = $derived(
		hoverIndex ??
			(keyboardActive && keyboardIndex !== null && keyboardIndex < data.length ? keyboardIndex : null),
	);
	const cursor = $derived(activeIndex === null ? null : geometry.cursor(activeIndex));
	const dots = $derived(activeIndex === null ? [] : geometry.activeDots(activeIndex));
	const tooltip = $derived(activeIndex === null ? null : geometry.tooltip(activeIndex));
	// Fractional border-box size: clientWidth rounds, which put a flipped tooltip half a pixel off React's.
	let tooltipBox = $state<ResizeObserverSize[]>();
	// Recharts anchors keyboard tooltips at (offset.top + chart height) / 2, not the plot's middle.
	const tooltipAnchor = $derived(
		tooltip
			? { x: tooltip.x, y: hoverIndex !== null && pointerY !== null ? pointerY : (geometry.plot.y + height) / 2 }
			: null,
	);
	const tooltipAt = $derived(
		tooltipAnchor
			? tooltipPosition({
					anchor: tooltipAnchor,
					size: { width: tooltipBox?.[0]?.inlineSize ?? 0, height: tooltipBox?.[0]?.blockSize ?? 0 },
					bounds: geometry.plot,
					offset: layout.tooltipOffset,
				})
			: null,
	);
	// Recharts names the side the tooltip sits on relative to the cursor.
	const tooltipPlacement = $derived(
		tooltipAt && tooltipAnchor
			? `recharts-tooltip-wrapper-${tooltipAt.x >= tooltipAnchor.x ? "right" : "left"} recharts-tooltip-wrapper-${tooltipAt.y >= tooltipAnchor.y ? "bottom" : "top"}`
			: undefined,
	);
	const shown = $derived(frame ?? usageChartFrameOf(geometry));

	$effect(() => {
		if (!surface) return;
		const style = getComputedStyle(surface);
		measureText = createCanvasTextMeasurer(
			`${style.fontStyle} ${style.fontWeight} ${layout.fontSize}px ${style.fontFamily}`,
		);
	});

	// Recharts animates every change from the frame on screen (new series reveal left to right,
	// new bars grow from the axis); with reduced motion it draws the final frame straight away.
	$effect(() => {
		const target = geometry;
		const from = untrack(() => frame);
		if (reducedMotion || target.empty) {
			frame = usageChartFrameOf(target);
			return;
		}
		const duration = USAGE_CHART_ANIMATION[type].duration;
		let started: number | undefined;
		let request = 0;
		const step = (now: number) => {
			started ??= now;
			const elapsed = (now - started) / duration;
			frame = usageChartFrame(from, target, elapsed >= 1 ? 1 : easeUsageChart(elapsed));
			if (elapsed < 1) request = requestAnimationFrame(step);
		};
		frame = usageChartFrame(from, target, 0);
		request = requestAnimationFrame(step);
		return () => cancelAnimationFrame(request);
	});

	function pointerMove(event: PointerEvent) {
		if (!surface) return;
		const rect = surface.getBoundingClientRect();
		const x = (event.clientX - rect.left) * (rect.width ? width / rect.width : 1);
		const y = (event.clientY - rect.top) * (rect.height ? height / rect.height : 1);
		hoverIndex = geometry.indexAt(x, y);
		pointerY = y;
		// Hovering a day hands the tooltip to the mouse, so leaving the chart does not bring the keyboard one back.
		if (hoverIndex !== null) keyboardActive = false;
	}

	function pointerLeave() {
		hoverIndex = null;
		pointerY = null;
	}

	// Recharts throttles hover to the next frame, so a click's hover lands after its focus and hides the keyboard tooltip.
	function focus() {
		if (keyboardIndex === null && data.length > 0) {
			keyboardIndex = 0;
			keyboardActive = !pointerPressed;
		}
		pointerPressed = false;
	}

	function keyDown(event: KeyboardEvent) {
		const count = data.length;
		if (event.key === "Enter") {
			if (keyboardIndex !== null && keyboardIndex < count) keyboardActive = !keyboardActive;
			return;
		}
		if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
		const step = event.key === "ArrowRight" ? 1 : -1;
		const next =
			keyboardIndex === null || keyboardIndex >= count
				? step > 0
					? 0
					: count - 1
				: keyboardIndex + step;
		if (next < 0 || next >= count) return;
		keyboardIndex = next;
		keyboardActive = true;
	}
</script>

<div
	class="recharts-wrapper"
	style:position="relative"
	style:cursor="default"
	style:width="{width}px"
	style:height="{height}px"
	><div
		tabindex="-1"
		class={["recharts-tooltip-wrapper", tooltipPlacement]}
		bind:borderBoxSize={tooltipBox}
		style:visibility={tooltipAt ? "visible" : "hidden"}
		style:pointer-events="none"
		style:position="absolute"
		style:top="0px"
		style:left="0px"
		style:transform={tooltipAt ? `translate(${tooltipAt.x}px, ${tooltipAt.y}px)` : undefined}
		><ChartTooltipContent
			active={tooltip !== null}
			label={tooltip?.label}
			payload={tooltip?.items.map((item) => ({
				name: item.name,
				color: item.color,
				value: item.formattedValue,
				dataKey: item.key,
			}))}
		/></div
	><!-- Recharts' accessibility layer: the surface is a focusable application driven by arrow keys and Enter. --><!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions --><svg
		bind:this={surface}
		role="application"
		tabindex="0"
		class="recharts-surface"
		{width}
		{height}
		viewBox="0 0 {width} {height}"
		style:width="100%"
		style:height="100%"
		style:display="block"
		onpointermove={pointerMove}
		onpointerleave={pointerLeave}
		onpointerdown={() => {
			pointerPressed = true;
		}}
		onpointerup={() => {
			pointerPressed = false;
		}}
		onfocus={focus}
		onblur={() => {
			keyboardActive = false;
		}}
		onkeydown={keyDown}
	>
		<g class="recharts-cartesian-grid">
			<g class="recharts-cartesian-grid-horizontal">
				{#each geometry.gridLines as y (y)}
					<line
						stroke-dasharray="3 3"
						stroke="#ccc"
						fill="none"
						x1={geometry.plot.x}
						y1={y}
						x2={geometry.plot.x + geometry.plot.width}
						y2={y}
					/>
				{/each}
			</g>
		</g>
		<!-- Recharts paints the bar cursor under the bars but the line cursor and active dots over the areas, below the axes. -->
		{#if cursor?.type === "rect"}
			<path
				class="recharts-rectangle recharts-tooltip-cursor"
				fill="var(--senly-color-muted, #f0f0f2)"
				stroke="none"
				pointer-events="none"
				d={roundedRectPath(cursor.x, cursor.y, cursor.width, cursor.height, [0, 0, 0, 0])}
			/>
		{/if}
		{#if type === "area"}
			<defs>
				{#each geometry.series as item (item.key)}
					<linearGradient
						id={usageChartGradientId(instanceId, item.key)}
						x1="0"
						y1="0"
						x2="0"
						y2="1"
					>
						<stop offset="0%" style:stop-color={item.colorVar} style:stop-opacity="0.24" />
						<stop offset="100%" style:stop-color={item.colorVar} style:stop-opacity="0" />
					</linearGradient>
				{/each}
			</defs>
			<!-- Recharts draws no area for a single datum; the dots below mark it instead. -->
			{#each data.length > 1 ? shown.areas : [] as area (area.series.key)}
				<g class="recharts-layer recharts-area">
					{#if area.reveal}
						<defs>
							<clipPath id={usageChartGradientId(instanceId, `${area.series.key}-reveal`)}>
								<rect
									x={area.reveal.x}
									y={area.reveal.y}
									width={area.reveal.width}
									height={area.reveal.height}
								/>
							</clipPath>
						</defs>
					{/if}
					<g
						class="recharts-layer"
						clip-path={area.reveal
							? `url(#${usageChartGradientId(instanceId, `${area.series.key}-reveal`)})`
							: undefined}
					>
						<path
							name={area.series.label}
							stroke-width={layout.strokeWidth}
							fill="url(#{usageChartGradientId(instanceId, area.series.key)})"
							fill-opacity="0.6"
							stroke="none"
							class="recharts-curve recharts-area-area"
							d={area.areaPath}
						/>
						<path
							name={area.series.label}
							stroke-width={layout.strokeWidth}
							fill="none"
							fill-opacity="0.6"
							class="recharts-curve recharts-area-curve"
							stroke={area.series.colorVar}
							d={area.linePath}
						/>
					</g>
				</g>
			{/each}
		{:else}
			{#each shown.bars as group (group.series.key)}
				<g class="recharts-layer recharts-bar">
					<g class="recharts-layer recharts-bar-rectangles">
						{#each group.bars as bar (bar.index)}
							<g class="recharts-layer recharts-bar-rectangle">
								<path
									name={group.series.label}
									fill={group.series.colorVar}
									class="recharts-rectangle"
									d={bar.path}
								/>
							</g>
						{/each}
					</g>
				</g>
			{/each}
		{/if}
		{#each geometry.areas as area (area.series.key)}
			{#if area.dots.length > 0}
				<g class="recharts-layer recharts-area-dots">
					{#each area.dots as dot (dot.key)}
						<circle
							class="recharts-dot recharts-area-dot"
							cx={dot.cx}
							cy={dot.cy}
							r={dot.r}
							fill={dot.color}
							stroke-width="0"
						/>
					{/each}
				</g>
			{/if}
		{/each}
		{#if cursor?.type === "line"}
			<path
				class="recharts-curve recharts-tooltip-cursor"
				stroke="var(--senly-color-border-strong, #82828a)"
				stroke-width="1"
				fill="none"
				pointer-events="none"
				d="M{cursor.x1},{cursor.y1}L{cursor.x2},{cursor.y2}"
			/>
		{/if}
		{#each dots as dot (dot.key)}
			<g class="recharts-layer recharts-active-dot">
				<circle
					cx={dot.cx}
					cy={dot.cy}
					r={dot.r}
					fill={dot.color}
					stroke="#fff"
					stroke-width="0"
					class="recharts-dot"
				/>
			</g>
		{/each}
		<g class="recharts-layer recharts-cartesian-axis recharts-xAxis xAxis">
			<g class="recharts-cartesian-axis-tick-labels recharts-xAxis-tick-labels">
				{#each geometry.xTicks as tick (tick.index)}
					<g class="recharts-layer recharts-cartesian-axis-tick-label">
						<text
							stroke="none"
							font-size={layout.fontSize}
							x={tick.labelX}
							y={tick.labelY}
							class="recharts-text recharts-cartesian-axis-tick-value"
							text-anchor={layout.xTickText.textAnchor}
							fill="#666"><tspan x={tick.labelX} dy={layout.xTickText.dy}>{tick.label}</tspan></text
						>
					</g>
				{/each}
			</g>
		</g>
		<g class="recharts-layer recharts-cartesian-axis recharts-yAxis yAxis">
			<g class="recharts-cartesian-axis-tick-labels recharts-yAxis-tick-labels">
				{#each geometry.yTicks as tick (tick.value)}
					<g class="recharts-layer recharts-cartesian-axis-tick-label">
						<text
							stroke="none"
							font-size={layout.fontSize}
							x={tick.labelX}
							y={tick.labelY}
							class="recharts-text recharts-cartesian-axis-tick-value"
							text-anchor={layout.yTickText.textAnchor}
							fill="#666"><tspan x={tick.labelX} dy={layout.yTickText.dy}>{tick.label}</tspan></text
						>
					</g>
				{/each}
			</g>
		</g>
	</svg>
</div>
