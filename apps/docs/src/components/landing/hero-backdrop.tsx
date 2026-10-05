import "./hero-backdrop.css";

const W = 1440;
// Covers the whole hero: the headline block (top ~630px) and the code panel below it.
const H = 1150;
const STEP = 20;
const LEVELS = 52;
// Counted down from the highest level, which rings the ridges beside the code panel.
const EMBER_LEVELS = [3, 7, 12];
// Every fifth line is drawn heavier, like the index contours on a survey map.
const INDEX_EVERY = 5;

type Point = readonly [number, number];
type Contour = { d: string; kind: "minor" | "index" | "ember" };

function bump(
	x: number,
	y: number,
	cx: number,
	cy: number,
	rx: number,
	ry: number,
) {
	const dx = (x - cx) / rx;
	const dy = (y - cy) / ry;
	return Math.exp(-(dx * dx + dy * dy));
}

// Terrain height: a slope that levels off where the code panel starts, a flat-topped plateau
// under the headline so its flanks ring the text, side ridges, and two ridges flanking the
// code panel so the contours wrap around it.
function height(px: number, py: number) {
	const x = px + 46 * Math.sin(py / 97 + 0.8) + 22 * Math.sin(py / 41 + 2.1);
	const y = py + 34 * Math.sin(px / 131 + 1.7) + 14 * Math.sin(px / 53 + 0.4);
	const t = Math.min(y, 640) / 640;
	const pdx = (x - 720) / 560;
	const pdy = (y - 210) / 300;
	const r2 = pdx * pdx + pdy * pdy;
	return (
		2.6 * t * t +
		1.1 * Math.exp(-r2 * r2) +
		1.5 * bump(x, y, 150, 190, 250, 210) -
		0.7 * bump(x, y, 330, 420, 170, 140) +
		1.55 * bump(x, y, 1310, 210, 260, 220) -
		0.65 * bump(x, y, 1120, 430, 190, 150) +
		1.3 * bump(x, y, 120, 860, 280, 260) +
		1.35 * bump(x, y, 1320, 900, 280, 260) -
		0.5 * bump(x, y, 720, 900, 520, 300) +
		0.12 * Math.sin(x / 83 + y / 117) +
		0.08 * Math.cos(x / 61 - y / 73 + 1.3)
	);
}

// [start edge, end edge] per marching-squares case; edges are 0 top, 1 right, 2 bottom, 3 left.
const SEGMENTS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
	[],
	[[3, 2]],
	[[2, 1]],
	[[3, 1]],
	[[0, 1]],
	[],
	[[0, 2]],
	[[3, 0]],
	[[3, 0]],
	[[0, 2]],
	[],
	[[0, 1]],
	[[3, 1]],
	[[2, 1]],
	[[3, 2]],
	[],
];

function smoothPath(points: Point[], closed: boolean) {
	const f = (n: number) => Math.round(n * 10) / 10;
	if (points.length < 3)
		return `M${points.map((p) => `${f(p[0])} ${f(p[1])}`).join("L")}`;
	const mid = (a: Point, b: Point): Point => [
		(a[0] + b[0]) / 2,
		(a[1] + b[1]) / 2,
	];
	const start = closed
		? mid(points[points.length - 1]!, points[0]!)
		: points[0]!;
	let d = `M${f(start[0])} ${f(start[1])}`;
	const last = closed ? points.length : points.length - 1;
	for (let i = closed ? 0 : 1; i < last; i++) {
		const p = points[i]!;
		const m = mid(p, points[(i + 1) % points.length]!);
		d += `Q${f(p[0])} ${f(p[1])} ${f(m[0])} ${f(m[1])}`;
	}
	if (closed) return `${d}Z`;
	const end = points[points.length - 1]!;
	return `${d}L${f(end[0])} ${f(end[1])}`;
}

function buildContours(): Contour[] {
	const nx = Math.ceil(W / STEP) + 1;
	const ny = Math.ceil(H / STEP) + 1;
	const v = new Float64Array(nx * ny);
	let min = Infinity;
	let max = -Infinity;
	for (let j = 0; j < ny; j++) {
		for (let i = 0; i < nx; i++) {
			const value = height(i * STEP, j * STEP);
			v[j * nx + i] = value;
			if (value < min) min = value;
			if (value > max) max = value;
		}
	}

	const horizontalEdges = nx * ny;
	const contours: Contour[] = [];
	for (let l = 1; l <= LEVELS; l++) {
		const level = min + ((max - min) * l) / (LEVELS + 1);
		const edgePoint = (edge: number): Point => {
			const vertical = edge >= horizontalEdges;
			const k = vertical ? edge - horizontalEdges : edge;
			const i = k % nx;
			const j = (k - i) / nx;
			const a = v[k]!;
			const b = v[vertical ? k + nx : k + 1]!;
			const t = (level - a) / (b - a);
			return vertical ? [i * STEP, (j + t) * STEP] : [(i + t) * STEP, j * STEP];
		};

		const adjacency = new Map<number, number[]>();
		const link = (a: number, b: number) => {
			const list = adjacency.get(a);
			if (list) list.push(b);
			else adjacency.set(a, [b]);
		};
		for (let j = 0; j < ny - 1; j++) {
			for (let i = 0; i < nx - 1; i++) {
				const tl = v[j * nx + i]!;
				const tr = v[j * nx + i + 1]!;
				const br = v[(j + 1) * nx + i + 1]!;
				const bl = v[(j + 1) * nx + i]!;
				const index =
					(tl >= level ? 8 : 0) |
					(tr >= level ? 4 : 0) |
					(br >= level ? 2 : 0) |
					(bl >= level ? 1 : 0);
				const edges = [
					j * nx + i,
					horizontalEdges + j * nx + i + 1,
					(j + 1) * nx + i,
					horizontalEdges + j * nx + i,
				];
				let pairs = SEGMENTS[index]!;
				if (index === 5 || index === 10) {
					const centreHigh = (tl + tr + br + bl) / 4 >= level;
					pairs =
						(index === 5) === centreHigh
							? [
									[0, 1],
									[2, 3],
								]
							: [
									[0, 3],
									[2, 1],
								];
				}
				for (const [a, b] of pairs) {
					link(edges[a]!, edges[b]!);
					link(edges[b]!, edges[a]!);
				}
			}
		}

		const visited = new Set<number>();
		const walk = (start: number) => {
			const chain = [start];
			visited.add(start);
			let current = start;
			for (;;) {
				const next = adjacency.get(current)?.find((n) => !visited.has(n));
				if (next === undefined) break;
				visited.add(next);
				chain.push(next);
				current = next;
			}
			return chain;
		};
		const down = LEVELS - l;
		const kind = EMBER_LEVELS.includes(down)
			? "ember"
			: down % INDEX_EVERY === 0
				? "index"
				: "minor";
		const emit = (chain: number[], closed: boolean) => {
			if (chain.length < 6) return;
			contours.push({ d: smoothPath(chain.map(edgePoint), closed), kind });
		};
		for (const [edge, neighbours] of adjacency) {
			if (neighbours.length === 1 && !visited.has(edge))
				emit(walk(edge), false);
		}
		for (const edge of adjacency.keys()) {
			if (!visited.has(edge)) emit(walk(edge), true);
		}
	}
	return contours;
}

const CONTOURS = buildContours();
const pathsOf = (kind: Contour["kind"]) =>
	CONTOURS.filter((c) => c.kind === kind).map((c) => c.d);
const MINOR = pathsOf("minor").join("");
const INDEX = pathsOf("index").join("");
const EMBER = pathsOf("ember");

/** Survey map on drafting paper: a faint blueprint grid with + markers under ember contour lines. */
export function HeroBackdrop() {
	return (
		<div
			aria-hidden="true"
			className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
		>
			<div className="hero-blueprint" />
			<div className="hero-contours absolute inset-0">
				<svg
					className="hero-contours__map"
					viewBox={`0 0 ${W} ${H}`}
					preserveAspectRatio="xMidYMin slice"
					fill="none"
				>
					<path
						d={MINOR}
						stroke="#131316"
						strokeOpacity="0.14"
						strokeWidth="1"
						vectorEffect="non-scaling-stroke"
					/>
					<path
						d={INDEX}
						stroke="#131316"
						strokeOpacity="0.26"
						strokeWidth="1"
						vectorEffect="non-scaling-stroke"
					/>
					{EMBER.map((d, i) => (
						<path
							key={d}
							className="hero-contours__ember"
							style={{ animationDelay: `${-i * 7}s` }}
							d={d}
							stroke="var(--color-brand)"
							strokeOpacity="0.55"
							strokeWidth="1"
							vectorEffect="non-scaling-stroke"
						/>
					))}
				</svg>
			</div>
		</div>
	);
}

/** Drafting corners that frame the headline like a measured part on a drawing. */
export function HeroCorners() {
	return (
		<span aria-hidden="true" className="pointer-events-none max-sm:hidden">
			<span className="hero-corner -top-5 -left-8 border-t border-l" />
			<span className="hero-corner -top-5 -right-8 border-t border-r" />
			<span className="hero-corner -bottom-5 -left-8 border-b border-l" />
			<span className="hero-corner -right-8 -bottom-5 border-r border-b" />
		</span>
	);
}
