import {
	type CornerRadius,
	monotoneAreaPath,
	monotoneLinePath,
	roundedRectPath,
} from "./paths";
import { type ResolvedChartSeries, resolveSeries } from "./series";
import { niceTicks, preserveEndTicks } from "./ticks";
import type {
	ChartPoint,
	ChartRect,
	UsageChartDatum,
	UsageChartSeries,
	UsageChartType,
} from "./types";

/** The React chart's recharts settings, so every renderer lays out the same plot. */
export const USAGE_CHART_LAYOUT = {
	margin: { top: 8, right: 0, bottom: 0, left: 0 },
	/** Narrowest value axis; it widens to fit its longest label. */
	yAxisWidth: 48,
	/** Room left of the longest value label, so it never touches the card edge. */
	yAxisInset: 4,
	xAxisHeight: 30,
	tickSize: 6,
	tickMargin: 8,
	xMinTickGap: 24,
	yMinTickGap: 5,
	tickCount: 5,
	fontSize: 12,
	lineHeight: 15,
	barCategoryGap: 0.1,
	/** A lone day or a short range would otherwise draw slabs as wide as the plot. */
	maxBarSize: 64,
	barRadius: 3,
	strokeWidth: 1.5,
	activeDotRadius: 3,
	tooltipOffset: 10,
	xTickText: { textAnchor: "middle", dy: "0.71em" },
	yTickText: { textAnchor: "end", dy: "0.355em" },
} as const;

/**
 * Recharts' class names. The shared chart CSS targets them, so the Vue and
 * Svelte SVG uses them too.
 */
export const USAGE_CHART_SVG_CLASSES = {
	surface: "recharts-surface",
	grid: "recharts-cartesian-grid",
	gridHorizontal: "recharts-cartesian-grid-horizontal",
	axis: "recharts-cartesian-axis",
	xAxis: "recharts-cartesian-axis recharts-xAxis xAxis",
	yAxis: "recharts-cartesian-axis recharts-yAxis yAxis",
	axisTick: "recharts-cartesian-axis-tick",
	axisTickValue: "recharts-text recharts-cartesian-axis-tick-value",
	area: "recharts-area",
	areaArea: "recharts-area-area",
	areaCurve: "recharts-curve recharts-area-curve",
	bar: "recharts-bar",
	barRectangle: "recharts-rectangle recharts-bar-rectangle",
	cursor: "recharts-tooltip-cursor",
	activeDot: "recharts-active-dot",
} as const;

export interface UsageChartGeometryInput {
	data: readonly UsageChartDatum[];
	series: readonly UsageChartSeries[];
	type?: UsageChartType;
	/** Size of the SVG surface in CSS pixels. */
	width: number;
	height: number;
	formatValue?: (value: number) => string;
	/** Rendered width of an x-axis label; decides which labels fit. Defaults to an 11px estimate. */
	measureText?: (text: string) => number;
}

export interface UsageChartXTick {
	index: number;
	label: string;
	/** Category centre. */
	x: number;
	/** Label anchor; the last label is pulled left when it would overflow. */
	labelX: number;
	labelY: number;
}

export interface UsageChartYTick {
	value: number;
	label: string;
	y: number;
	labelX: number;
	labelY: number;
}

export interface UsageChartValuePoint extends ChartPoint {
	value: number;
}

export interface UsageChartAreaSeries {
	series: ResolvedChartSeries;
	/** Stroke; one `M` run per unbroken stretch of values. */
	linePath: string;
	/** Fill down to zero, same runs as `linePath`. */
	areaPath: string;
	/** One entry per datum; `null` where the value is missing. */
	points: (UsageChartValuePoint | null)[];
	/** A single datum draws no line, so it is marked with a dot, as recharts does. */
	dots: UsageChartActiveDot[];
}

export interface UsageChartBar extends ChartRect {
	index: number;
	value: number;
	radius: CornerRadius;
	path: string;
}

export interface UsageChartBarSeries {
	series: ResolvedChartSeries;
	/** Zero-height segments are left out, as recharts does. */
	bars: UsageChartBar[];
}

export type UsageChartCursor =
	| { type: "line"; x1: number; y1: number; x2: number; y2: number }
	| ({ type: "rect" } & ChartRect);

export interface UsageChartActiveDot {
	key: string;
	cx: number;
	cy: number;
	r: number;
	color: string;
}

export interface UsageChartTooltipItem {
	key: string;
	name: string;
	color: string;
	value: number;
	formattedValue: string;
}

export interface UsageChartTooltip {
	index: number;
	label: string;
	/** Category centre; pair with the pointer's y for `tooltipPosition`. */
	x: number;
	items: UsageChartTooltipItem[];
}

export interface UsageChartGeometry {
	type: UsageChartType;
	width: number;
	height: number;
	plot: ChartRect;
	/** True when there is nothing to plot: no data, or no room for the plot. */
	empty: boolean;
	domain: readonly [number, number];
	series: ResolvedChartSeries[];
	/** Centre x of every datum. */
	categoryX: number[];
	/** Band width per datum in bar mode; 0 in area mode. */
	bandwidth: number;
	xTicks: UsageChartXTick[];
	yTicks: UsageChartYTick[];
	/** y of each dashed horizontal grid line. */
	gridLines: number[];
	areas: UsageChartAreaSeries[];
	bars: UsageChartBarSeries[];
	/** Datum under the pointer (SVG coordinates), or null outside the plot. */
	indexAt(x: number, y: number): number | null;
	cursor(index: number): UsageChartCursor | null;
	activeDots(index: number): UsageChartActiveDot[];
	tooltip(index: number): UsageChartTooltip | null;
}

// Usage cannot go below zero; a negative reading is treated as zero rather
// than dragging the axis under the baseline.
function readValue(raw: number | string | undefined): number | null {
	const value =
		raw === undefined || String(raw).trim() === "" ? Number.NaN : Number(raw);
	if (!Number.isFinite(value)) return null;
	return Math.max(0, value);
}

function nearestIndex(coordinate: number, centres: readonly number[]) {
	const last = centres.length - 1;
	for (let i = 0; i < last; i++) {
		const current = centres[i] ?? 0;
		const next = centres[i + 1] ?? 0;
		if (coordinate <= (current + next) / 2) return i;
	}
	return last;
}

const estimateText = (text: string) =>
	text.length * USAGE_CHART_LAYOUT.fontSize * 0.6;

function valueMax(values: readonly (number | null)[][], type: UsageChartType) {
	let max = 0;
	const count = values[0]?.length ?? 0;
	for (let i = 0; i < count; i++) {
		let stack = 0;
		for (const row of values) {
			const value = row[i] ?? 0;
			if (type === "bar") stack += value;
			else if (value > max) max = value;
		}
		if (stack > max) max = stack;
	}
	return max;
}

function axisWidth(
	labels: readonly string[],
	measureText: (text: string) => number,
) {
	const layout = USAGE_CHART_LAYOUT;
	const widest = Math.max(0, ...labels.map(measureText));
	return Math.max(
		layout.yAxisWidth,
		Math.ceil(widest) + layout.tickSize + layout.tickMargin + layout.yAxisInset,
	);
}

/**
 * Value-axis width for this data, the same number `computeUsageChartGeometry`
 * lays out with; the React chart passes it to recharts' YAxis.
 */
export function usageChartYAxisWidth(
	input: Omit<UsageChartGeometryInput, "width" | "height">,
): number {
	if (input.data.length === 0) return USAGE_CHART_LAYOUT.yAxisWidth;
	const formatValue =
		input.formatValue ?? ((value: number) => value.toLocaleString());
	const values = resolveSeries(input.series).map((item) =>
		input.data.map((datum) => readValue(datum[item.key])),
	);
	const ticks = niceTicks(
		0,
		valueMax(values, input.type ?? "area"),
		USAGE_CHART_LAYOUT.tickCount,
	);
	return axisWidth(ticks.map(formatValue), input.measureText ?? estimateText);
}

export function computeUsageChartGeometry(
	input: UsageChartGeometryInput,
): UsageChartGeometry {
	const layout = USAGE_CHART_LAYOUT;
	const type = input.type ?? "area";
	const width = Math.max(0, input.width);
	const height = Math.max(0, input.height);
	const formatValue =
		input.formatValue ?? ((value: number) => value.toLocaleString());
	const measureText = input.measureText ?? estimateText;
	const { data } = input;
	const series = resolveSeries(input.series);
	const values = series.map((item) =>
		data.map((datum) => readValue(datum[item.key])),
	);
	const dataMax = valueMax(values, type);
	const count = data.length;
	const allTicks = count === 0 ? [] : niceTicks(0, dataMax, layout.tickCount);
	const yAxisWidth =
		count === 0
			? layout.yAxisWidth
			: axisWidth(allTicks.map(formatValue), measureText);

	const plot: ChartRect = {
		x: layout.margin.left + yAxisWidth,
		y: layout.margin.top,
		width: Math.max(
			0,
			width - layout.margin.left - layout.margin.right - yAxisWidth,
		),
		height: Math.max(
			0,
			height - layout.margin.top - layout.margin.bottom - layout.xAxisHeight,
		),
	};
	const plotBottom = plot.y + plot.height;
	const empty = count === 0 || plot.width <= 0 || plot.height <= 0;

	const tickValues = empty ? [] : allTicks;

	const domain: readonly [number, number] = [
		Math.min(0, tickValues[0] ?? 0),
		Math.max(dataMax, tickValues[tickValues.length - 1] ?? 0),
	];
	const span = domain[1] - domain[0];
	// d3 scaleLinear's normalize-then-interpolateNumber arithmetic, so values
	// carry the same float noise as recharts' and paths match byte for byte.
	const yAt = (value: number) => {
		if (span <= 0) return plotBottom;
		const t = (value - domain[0]) / span;
		return plotBottom * (1 - t) + plot.y * t;
	};

	const bandwidth = type === "bar" && count > 0 ? plot.width / count : 0;
	const xAt = (i: number) => {
		if (type === "bar") return plot.x + bandwidth * i + bandwidth / 2;
		if (count === 1) return plot.x + plot.width / 2;
		return plot.x + (plot.width / (count - 1)) * i;
	};
	const categoryX = data.map((_, i) => xAt(i));

	const xLabelY = plotBottom + layout.tickSize + layout.tickMargin;
	const xTicks: UsageChartXTick[] = empty
		? []
		: preserveEndTicks(
				data.map((datum, index) => ({
					index,
					label: String(datum.date),
					coordinate: xAt(index),
				})),
				{
					start: 0,
					end: width,
					minTickGap: layout.xMinTickGap,
					size: (tick) => measureText(tick.label),
				},
			).map(({ tick, labelCoordinate }) => ({
				index: tick.index,
				label: tick.label,
				x: tick.coordinate,
				labelX: labelCoordinate,
				labelY: xLabelY,
			}));

	const yLabelX = plot.x - layout.tickSize - layout.tickMargin;
	const yTicks: UsageChartYTick[] = preserveEndTicks(
		tickValues.map((value) => ({ value, coordinate: yAt(value) })),
		{
			start: 0,
			end: height,
			minTickGap: layout.yMinTickGap,
			size: () => layout.lineHeight,
		},
	).map(({ tick, labelCoordinate }) => ({
		value: tick.value,
		label: formatValue(tick.value),
		y: tick.coordinate,
		labelX: yLabelX,
		labelY: labelCoordinate,
	}));

	const gridLines = empty
		? []
		: [...new Set([...yTicks.map((tick) => tick.y), plot.y, plotBottom])].sort(
				(a, b) => a - b,
			);

	const areas: UsageChartAreaSeries[] =
		type === "area" && !empty
			? series.map((item, s) => {
					const row = values[s] ?? [];
					const points = row.map((value, i) =>
						value === null ? null : { x: xAt(i), y: yAt(value), value },
					);
					const runs: UsageChartValuePoint[][] = [];
					let run: UsageChartValuePoint[] = [];
					for (const point of points) {
						if (point) run.push(point);
						else if (run.length > 0) {
							runs.push(run);
							run = [];
						}
					}
					if (run.length > 0) runs.push(run);
					const lone = count === 1 ? points[0] : null;
					return {
						series: item,
						linePath: runs.map((r) => monotoneLinePath(r)).join(""),
						areaPath: runs.map((r) => monotoneAreaPath(r, yAt(0))).join(""),
						points,
						dots: lone
							? [
									{
										key: item.key,
										cx: lone.x,
										cy: lone.y,
										r: layout.activeDotRadius,
										color: item.colorVar,
									},
								]
							: [],
					};
				})
			: [];

	// recharts' getBarPositions: the bar shrinks to maxBarSize and stays centred in its band.
	const gap = Math.min(bandwidth * layout.barCategoryGap, bandwidth);
	const rawBarWidth = bandwidth - 2 * gap;
	const fullBarWidth = rawBarWidth > 1 ? Math.round(rawBarWidth) : rawBarWidth;
	const barWidth = Math.min(fullBarWidth, layout.maxBarSize);
	const barOffset = gap + (fullBarWidth - barWidth) / 2;
	const stackTops = Array.from({ length: count }, () => 0);
	const bars: UsageChartBarSeries[] =
		type === "bar" && !empty
			? series.map((item, s) => {
					const row = values[s] ?? [];
					const radius: CornerRadius =
						s === series.length - 1
							? [layout.barRadius, layout.barRadius, 0, 0]
							: [0, 0, 0, 0];
					const segments: UsageChartBar[] = [];
					for (let i = 0; i < count; i++) {
						const value = row[i] ?? 0;
						const base = stackTops[i] ?? 0;
						const top = base + value;
						stackTops[i] = top;
						const y = yAt(top);
						const barHeight = yAt(base) - y;
						if (barHeight <= 0 || barWidth <= 0) continue;
						const x = plot.x + bandwidth * i + barOffset;
						segments.push({
							index: i,
							value,
							x,
							y,
							width: barWidth,
							height: barHeight,
							radius,
							path: roundedRectPath(x, y, barWidth, barHeight, radius),
						});
					}
					return { series: item, bars: segments };
				})
			: [];

	const valid = (index: number) =>
		!empty && Number.isInteger(index) && index >= 0 && index < count;

	return {
		type,
		width,
		height,
		plot,
		empty,
		domain,
		series,
		categoryX,
		bandwidth,
		xTicks,
		yTicks,
		gridLines,
		areas,
		bars,
		indexAt(x, y) {
			if (empty) return null;
			if (x < plot.x || x > plot.x + plot.width) return null;
			if (y < plot.y || y > plotBottom) return null;
			return nearestIndex(x, categoryX);
		},
		cursor(index) {
			if (!valid(index)) return null;
			const x = xAt(index);
			if (type === "bar") {
				return {
					type: "rect",
					x: x - bandwidth / 2,
					y: plot.y + 0.5,
					width: bandwidth,
					height: Math.max(0, plot.height - 1),
				};
			}
			return { type: "line", x1: x, y1: plot.y, x2: x, y2: plotBottom };
		},
		activeDots(index) {
			if (!valid(index)) return [];
			return areas.flatMap((area) => {
				const point = area.points[index];
				return point
					? [
							{
								key: area.series.key,
								cx: point.x,
								cy: point.y,
								r: layout.activeDotRadius,
								color: area.series.colorVar,
							},
						]
					: [];
			});
		},
		tooltip(index) {
			if (!valid(index)) return null;
			const items: UsageChartTooltipItem[] = [];
			series.forEach((item, s) => {
				const value = values[s]?.[index];
				if (value === null || value === undefined) return;
				items.push({
					key: item.key,
					name: item.label,
					color: item.colorVar,
					value,
					formattedValue: formatValue(value),
				});
			});
			return {
				index,
				label: String(data[index]?.date),
				x: xAt(index),
				items,
			};
		},
	};
}

/**
 * Top-left corner for the tooltip box: `offset` px right of and below the
 * anchor, flipped to the other side when it would leave `bounds`.
 */
export function tooltipPosition(options: {
	anchor: ChartPoint;
	size: { width: number; height: number };
	bounds: ChartRect;
	offset?: number;
}): ChartPoint {
	const offset = options.offset ?? USAGE_CHART_LAYOUT.tooltipOffset;
	const { anchor, size, bounds } = options;
	const place = (
		coordinate: number,
		dimension: number,
		start: number,
		extent: number,
	) => {
		const after = coordinate + offset;
		if (after + dimension > start + extent) {
			return Math.max(coordinate - dimension - Math.max(offset, 0), start);
		}
		return Math.max(after, start);
	};
	return {
		x: place(anchor.x, size.width, bounds.x, bounds.width),
		y: place(anchor.y, size.height, bounds.y, bounds.height),
	};
}
