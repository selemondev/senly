import type { ChartPoint } from "./types";

/** Rounds a path number to four decimals. */
export function round(value: number): number {
	const rounded = Math.round(value * 10_000) / 10_000;
	return Object.is(rounded, -0) ? 0 : rounded;
}

class MonotoneX {
	path = "";
	private line = Number.NaN;
	private step = 0;
	private x0 = Number.NaN;
	private y0 = Number.NaN;
	private x1 = Number.NaN;
	private y1 = Number.NaN;
	private t0 = Number.NaN;

	areaStart() {
		this.line = 0;
	}

	areaEnd() {
		this.line = Number.NaN;
	}

	lineStart() {
		this.x0 = this.x1 = this.y0 = this.y1 = this.t0 = Number.NaN;
		this.step = 0;
	}

	lineEnd() {
		if (this.step === 2) this.path += `L${this.x1},${this.y1}`;
		else if (this.step === 3) this.curve(this.t0, this.slope2(this.t0));
		if (this.line || (this.line !== 0 && this.step === 1)) this.path += "Z";
		this.line = 1 - this.line;
	}

	point(x: number, y: number) {
		let t1 = Number.NaN;
		if (x === this.x1 && y === this.y1) return;
		if (this.step === 0) {
			this.step = 1;
			this.path += `${this.line ? "L" : "M"}${x},${y}`;
		} else if (this.step === 1) {
			this.step = 2;
		} else if (this.step === 2) {
			this.step = 3;
			t1 = this.slope3(x, y);
			this.curve(this.slope2(t1), t1);
		} else {
			t1 = this.slope3(x, y);
			this.curve(this.t0, t1);
		}
		this.x0 = this.x1;
		this.x1 = x;
		this.y0 = this.y1;
		this.y1 = y;
		this.t0 = t1;
	}

	private slope3(x2: number, y2: number) {
		const h0 = this.x1 - this.x0;
		const h1 = x2 - this.x1;
		const s0 = (this.y1 - this.y0) / (h0 || (h1 < 0 ? -0 : 0));
		const s1 = (y2 - this.y1) / (h1 || (h0 < 0 ? -0 : 0));
		const p = (s0 * h1 + s1 * h0) / (h0 + h1);
		const sign = (v: number) => (v < 0 ? -1 : 1);
		return (
			(sign(s0) + sign(s1)) *
				Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p)) || 0
		);
	}

	private slope2(t: number) {
		const h = this.x1 - this.x0;
		return h ? ((3 * (this.y1 - this.y0)) / h - t) / 2 : t;
	}

	private curve(t0: number, t1: number) {
		const dx = (this.x1 - this.x0) / 3;
		this.path += `C${this.x0 + dx},${this.y0 + dx * t0},${this.x1 - dx},${this.y1 - dx * t1},${this.x1},${this.y1}`;
	}
}

/** Monotone-curve stroke for one unbroken run of points. */
export function monotoneLinePath(points: readonly ChartPoint[]): string {
	const curve = new MonotoneX();
	curve.lineStart();
	for (const point of points) curve.point(point.x, point.y);
	curve.lineEnd();
	return curve.path;
}

/** Monotone-curve fill for one unbroken run of points, closed along `baseline`. */
export function monotoneAreaPath(
	points: readonly ChartPoint[],
	baseline: number,
): string {
	if (points.length === 0) return "";
	const curve = new MonotoneX();
	curve.areaStart();
	curve.lineStart();
	for (const point of points) curve.point(point.x, point.y);
	curve.lineEnd();
	curve.lineStart();
	for (let i = points.length - 1; i >= 0; i--)
		curve.point(points[i]!.x, baseline);
	curve.lineEnd();
	curve.areaEnd();
	return curve.path;
}

export type CornerRadius = readonly [
	topLeft: number,
	topRight: number,
	bottomRight: number,
	bottomLeft: number,
];

/** Rounded-rectangle path for a non-negative box; radii clamp to half the shorter side. */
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
