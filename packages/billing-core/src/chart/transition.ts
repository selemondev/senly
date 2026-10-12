import { USAGE_CHART_LAYOUT, type UsageChartGeometry } from "./geometry";
import {
	type CornerRadius,
	monotoneAreaPath,
	monotoneLinePath,
	round,
	roundedRectPath,
} from "./paths";
import type { ResolvedChartSeries } from "./series";
import type { ChartRect } from "./types";

const ACCURACY = 1e-4;

// recharts 3.10.1 animation/easing.js `configBezier("ease")`, Newton steps and
// early-exit test included, so frames land on the same values as the React chart.
const EASE = [0.25, 0.1, 0.25, 1] as const;

function bezierAxis(c1: number, c2: number, t: number): number {
	return (
		3 * c1 * t + (3 * c2 - 6 * c1) * t ** 2 + (3 * c1 - 3 * c2 + 1) * t ** 3
	);
}

function bezierSlope(c1: number, c2: number, t: number): number {
	return (
		3 * c1 + 2 * (3 * c2 - 6 * c1) * t + 3 * (3 * c1 - 3 * c2 + 1) * t ** 2
	);
}

/** Recharts' `"ease"` timing, cubic-bezier(0.25, 0.1, 0.25, 1), for elapsed time 0..1. */
export function easeUsageChart(elapsed: number): number {
	const [x1, y1, x2, y2] = EASE;
	const time = elapsed > 1 ? 1 : elapsed;
	let x = time;
	for (let i = 0; i < 8; ++i) {
		const offset = bezierAxis(x1, x2, x) - time;
		const slope = bezierSlope(x1, x2, x);
		if (Math.abs(offset - time) < ACCURACY || slope < ACCURACY)
			return bezierAxis(y1, y2, x);
		x = Math.min(1, Math.max(0, x - offset / slope));
	}
	return bezierAxis(y1, y2, x);
}

export interface UsageChartFramePoint {
	x: number;
	/** Null breaks the line, as a missing value does. */
	y: number | null;
}

export interface UsageChartFrameArea {
	series: ResolvedChartSeries;
	/** One entry per datum. */
	points: UsageChartFramePoint[];
	baseline: number;
	linePath: string;
	areaPath: string;
	/** Clip rect while a new series is revealed left to right; null otherwise. */
	reveal: ChartRect | null;
}

export interface UsageChartFrameBar extends ChartRect {
	index: number;
	radius: CornerRadius;
	path: string;
}

export interface UsageChartFrameBarSeries {
	series: ResolvedChartSeries;
	/** One entry per datum, zero-height ones included, so the next transition can start from this frame. */
	items: UsageChartFrameBar[];
	/** The rectangles to draw: `items` without zero-size ones. */
	bars: UsageChartFrameBar[];
}

/** What the chart draws at one moment; pass the last one back as `from` when the data changes mid-transition. */
export interface UsageChartFrame {
	areas: UsageChartFrameArea[];
	bars: UsageChartFrameBarSeries[];
}

// recharts' DataUtils.interpolate: rounded to four decimals.
function lerp(from: number, to: number, t: number): number {
	return round(from + t * (to - from));
}

function plotBottom(geometry: UsageChartGeometry): number {
	return geometry.plot.y + geometry.plot.height;
}

function areaPaths(points: readonly UsageChartFramePoint[], baseline: number) {
	const runs: { x: number; y: number }[][] = [];
	let run: { x: number; y: number }[] = [];
	for (const point of points) {
		if (point.y === null) {
			if (run.length > 0) runs.push(run);
			run = [];
		} else run.push({ x: point.x, y: point.y });
	}
	if (run.length > 0) runs.push(run);
	return {
		linePath: runs.map((r) => monotoneLinePath(r)).join(""),
		areaPath: runs.map((r) => monotoneAreaPath(r, baseline)).join(""),
	};
}

// recharts' Rectangle draws nothing for a zero width or height.
function drawn(items: readonly UsageChartFrameBar[]): UsageChartFrameBar[] {
	return items.filter((item) => item.width !== 0 && item.height !== 0);
}

// Recharts keeps zero-height segments as animation items, so a value that
// grows from 0 rises from its stack position instead of entering.
function finalBarItems(
	geometry: UsageChartGeometry,
): UsageChartFrameBarSeries[] {
	const { plot, bandwidth, categoryX } = geometry;
	const layout = USAGE_CHART_LAYOUT;
	const gap = Math.min(bandwidth * layout.barCategoryGap, bandwidth);
	const rawWidth = bandwidth - 2 * gap;
	const width = rawWidth > 1 ? Math.round(rawWidth) : rawWidth;
	const stackTops = categoryX.map(() => plotBottom(geometry));
	return geometry.bars.map(({ series, bars }, s) => {
		const byIndex = new Map(bars.map((bar) => [bar.index, bar]));
		const radius: CornerRadius =
			s === geometry.bars.length - 1
				? [layout.barRadius, layout.barRadius, 0, 0]
				: [0, 0, 0, 0];
		const items = categoryX.map((_, index): UsageChartFrameBar => {
			const bar = byIndex.get(index);
			if (bar) {
				stackTops[index] = bar.y;
				return {
					index,
					x: bar.x,
					y: bar.y,
					width: bar.width,
					height: bar.height,
					radius: bar.radius,
					path: bar.path,
				};
			}
			const x = plot.x + bandwidth * index + gap;
			const y = stackTops[index] ?? plotBottom(geometry);
			return {
				index,
				x,
				y,
				width,
				height: 0,
				radius,
				path: roundedRectPath(x, y, width, 0, radius),
			};
		});
		return { series, items, bars: drawn(items) };
	});
}

/** The settled frame for `geometry`: what every transition ends on. */
export function usageChartFrameOf(
	geometry: UsageChartGeometry,
): UsageChartFrame {
	const baseline = plotBottom(geometry);
	return {
		areas: geometry.areas.map((area) => ({
			series: area.series,
			points: area.points.map((point, i) => ({
				x: point?.x ?? geometry.categoryX[i] ?? 0,
				y: point?.y ?? null,
			})),
			baseline,
			linePath: area.linePath,
			areaPath: area.areaPath,
			reveal: null,
		})),
		bars: finalBarItems(geometry),
	};
}

// recharts matchByIndex: previous items stretch proportionally over the next ones.
function alignByIndex<T>(
	prev: readonly T[],
	length: number,
): (T | undefined)[] {
	const factor = prev.length / length;
	return Array.from({ length }, (_, i) => prev[Math.floor(i * factor)]);
}

// recharts AreaRevealShape's HorizontalClipRect.
function revealRect(
	points: readonly UsageChartFramePoint[],
	baseline: number,
	progress: number,
): ChartRect | null {
	const start = points[0]?.x;
	const end = points[points.length - 1]?.x;
	if (start === undefined || end === undefined) return null;
	const width = progress * Math.abs(start - end);
	const maxY = Math.max(baseline, ...points.map((point) => point.y || 0));
	const stroke = USAGE_CHART_LAYOUT.strokeWidth
		? Math.trunc(USAGE_CHART_LAYOUT.strokeWidth)
		: 1;
	return {
		x: start < end ? start : start - width,
		y: 0,
		width,
		height: Math.floor(maxY + stroke),
	};
}

/**
 * The frame `progress` (already eased) of the way from `from` to `to`, as
 * recharts animates Area and Bar: series are matched by key and points by
 * index; a series `from` lacks enters (areas reveal left to right, bars grow
 * from the baseline). Progress 1 returns `to` exactly.
 */
export function usageChartFrame(
	from: UsageChartFrame | null,
	to: UsageChartGeometry,
	progress: number,
): UsageChartFrame {
	const target = usageChartFrameOf(to);
	if (progress >= 1) return target;
	const prevAreas = new Map(from?.areas.map((area) => [area.series.key, area]));
	const prevBars = new Map(from?.bars.map((bars) => [bars.series.key, bars]));
	const base = plotBottom(to);

	const areas = target.areas.map((next): UsageChartFrameArea => {
		const prev = prevAreas.get(next.series.key);
		if (!prev) {
			return {
				...next,
				reveal: revealRect(next.points, next.baseline, progress),
			};
		}
		const aligned = alignByIndex(prev.points, next.points.length);
		const points = next.points.map((point, i) => {
			const before = aligned[i];
			if (!before) return point;
			return {
				x: lerp(before.x, point.x, progress),
				y:
					before.y === null || point.y === null
						? point.y
						: lerp(before.y, point.y, progress),
			};
		});
		const baseline = lerp(prev.baseline, next.baseline, progress);
		return {
			...next,
			points,
			baseline,
			...areaPaths(points, baseline),
			reveal: null,
		};
	});

	const bars = target.bars.map((next): UsageChartFrameBarSeries => {
		const prev = prevBars.get(next.series.key);
		const aligned = prev
			? alignByIndex(prev.items, next.items.length)
			: next.items.map(() => undefined);
		const items = next.items.map((item, i): UsageChartFrameBar => {
			const before = aligned[i];
			const box = before
				? {
						x: lerp(before.x, item.x, progress),
						y: lerp(before.y, item.y, progress),
						width: lerp(before.width, item.width, progress),
						height: lerp(before.height, item.height, progress),
					}
				: {
						x: item.x,
						y: lerp(base, item.y, progress),
						width: item.width,
						height: lerp(0, item.height, progress),
					};
			return {
				...item,
				...box,
				path: roundedRectPath(box.x, box.y, box.width, box.height, item.radius),
			};
		});
		return {
			series: next.series,
			items,
			bars: drawn(items),
		};
	});

	return { areas, bars };
}
