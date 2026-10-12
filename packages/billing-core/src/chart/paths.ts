import type { ChartPoint } from "./types";

/** Recharts rounds SVG path numbers to four decimals; so do we, to keep paths short and stable. */
export function round(value: number): number {
	const rounded = Math.round(value * 10_000) / 10_000;
	return Object.is(rounded, -0) ? 0 : rounded;
}

// Monotone cubic interpolation in x (Steffen 1990), as d3's curveMonotoneX,
// which is what recharts' `type="monotone"` draws.
function tangent(prev: ChartPoint, point: ChartPoint, next: ChartPoint) {
	const h0 = point.x - prev.x;
	const h1 = next.x - point.x;
	const s0 = (point.y - prev.y) / (h0 || (h1 < 0 ? -0 : 0));
	const s1 = (next.y - point.y) / (h1 || (h0 < 0 ? -0 : 0));
	const p = (s0 * h1 + s1 * h0) / (h0 + h1);
	const sign = (v: number) => (v < 0 ? -1 : 1);
	return (
		(sign(s0) + sign(s1)) *
			Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p)) || 0
	);
}

function endTangent(from: ChartPoint, to: ChartPoint, neighbour: number) {
	const h = to.x - from.x;
	return h ? ((3 * (to.y - from.y)) / h - neighbour) / 2 : neighbour;
}

/** Path commands after the initial move, for points with increasing x. */
function monotoneSegments(points: readonly ChartPoint[]): string {
	const unique: ChartPoint[] = [];
	for (const point of points) {
		const prev = unique.at(-1);
		if (!prev || prev.x !== point.x || prev.y !== point.y) unique.push(point);
	}
	const last = unique.length - 1;
	const second = unique[1];
	if (!second) return "";
	if (last === 1) return `L${round(second.x)},${round(second.y)}`;
	const slopes = unique.map((point, i) => {
		const prev = unique[i - 1];
		const next = unique[i + 1];
		return prev && next ? tangent(prev, point, next) : 0;
	});
	let path = "";
	for (let i = 1; i <= last; i++) {
		const from = unique[i - 1];
		const to = unique[i];
		if (!from || !to) continue;
		const t0 =
			i === 1 ? endTangent(from, to, slopes[1] ?? 0) : (slopes[i - 1] ?? 0);
		const t1 =
			i === last
				? endTangent(from, to, slopes[last - 1] ?? 0)
				: (slopes[i] ?? 0);
		const dx = (to.x - from.x) / 3;
		path += `C${round(from.x + dx)},${round(from.y + dx * t0)},${round(to.x - dx)},${round(to.y - dx * t1)},${round(to.x)},${round(to.y)}`;
	}
	return path;
}

/**
 * Stroke for one unbroken run of points. A lone point closes on itself
 * (`Mx,yZ`), which draws nothing, matching d3.
 */
export function monotoneLinePath(points: readonly ChartPoint[]): string {
	const first = points[0];
	if (!first) return "";
	const segments = monotoneSegments(points);
	return `M${round(first.x)},${round(first.y)}${segments === "" ? "Z" : segments}`;
}

/** Fill for one unbroken run of points, closed down to a flat `baseline`. */
export function monotoneAreaPath(
	points: readonly ChartPoint[],
	baseline: number,
): string {
	const first = points[0];
	const last = points[points.length - 1];
	if (!first || !last) return "";
	const base = round(baseline);
	return `M${round(first.x)},${round(first.y)}${monotoneSegments(points)}L${round(last.x)},${base}L${round(first.x)},${base}Z`;
}

export type CornerRadius = readonly [
	topLeft: number,
	topRight: number,
	bottomRight: number,
	bottomLeft: number,
];

/** Recharts' Rectangle path for a non-negative box, radii clamped to half the shorter side. */
export function roundedRectPath(
	x: number,
	y: number,
	width: number,
	height: number,
	radius: CornerRadius = [0, 0, 0, 0],
): string {
	const max = Math.min(Math.abs(round(width)) / 2, Math.abs(round(height)) / 2);
	const tl = Math.min(radius[0], max);
	const tr = Math.min(radius[1], max);
	const br = Math.min(radius[2], max);
	const bl = Math.min(radius[3], max);
	if (max <= 0 || tl + tr + br + bl === 0) {
		return `M ${round(x)},${round(y)} h ${round(width)} v ${round(height)} h ${round(-width)} Z`;
	}
	const right = x + width;
	const bottom = y + height;
	let path = `M${round(x)},${round(y + tl)}`;
	if (tl > 0)
		path += `A ${round(tl)},${round(tl)},0,0,1,${round(x + tl)},${round(y)}`;
	path += `L ${round(right - tr)},${round(y)}`;
	if (tr > 0)
		path += `A ${round(tr)},${round(tr)},0,0,1,${round(right)},${round(y + tr)}`;
	path += `L ${round(right)},${round(bottom - br)}`;
	if (br > 0)
		path += `A ${round(br)},${round(br)},0,0,1,${round(right - br)},${round(bottom)}`;
	path += `L ${round(x + bl)},${round(bottom)}`;
	if (bl > 0)
		path += `A ${round(bl)},${round(bl)},0,0,1,${round(x)},${round(bottom - bl)}`;
	return `${path}Z`;
}
