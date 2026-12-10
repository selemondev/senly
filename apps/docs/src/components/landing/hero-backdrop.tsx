import "./hero-backdrop.css";

const W = 1440;
const H = 1150;
const STEP = 20;
const LEVELS = 52;
const EMBER_LEVELS = [3, 7, 12];

type Point = readonly [number, number];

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

function simplify(points: Point[], eps: number): Point[] {
	if (points.length <= 2) return points;
	const [x1, y1] = points[0]!;
	const [x2, y2] = points[points.length - 1]!;
	const dx = x2 - x1;
	const dy = y2 - y1;
	const len2 = dx * dx + dy * dy;
	let maxD = 0;
	let index = 0;
	for (let i = 1; i < points.length - 1; i++) {
		const [px, py] = points[i]!;
		const d =
			len2 === 0
				? Math.hypot(px - x1, py - y1)
				: Math.abs(dy * px - dx * py + x2 * y1 - y2 * x1) / Math.sqrt(len2);
		if (d > maxD) {
			maxD = d;
			index = i;
		}
	}
	if (maxD > eps) {
		return [
			...simplify(points.slice(0, index + 1), eps).slice(0, -1),
			...simplify(points.slice(index), eps),
		];
	}
	return [points[0]!, points[points.length - 1]!];
}

function smoothPath(points: Point[], closed: boolean) {
	const simplified = simplify(points, 1.6);
	const r = (n: number) => Math.round(n);
	if (simplified.length < 3)
		return `M${simplified.map((p) => `${r(p[0])} ${r(p[1])}`).join("L")}`;
	const mid = (a: Point, b: Point): Point => [
		(a[0] + b[0]) / 2,
		(a[1] + b[1]) / 2,
	];
	const start = closed
		? mid(simplified[simplified.length - 1]!, simplified[0]!)
		: simplified[0]!;
	let cx = r(start[0]);
	let cy = r(start[1]);
	let d = `M${cx} ${cy}`;
	const last = closed ? simplified.length : simplified.length - 1;
	for (let i = closed ? 0 : 1; i < last; i++) {
		const p = simplified[i]!;
		const m = mid(p, simplified[(i + 1) % simplified.length]!);
		const px = r(p[0]);
		const py = r(p[1]);
		const mx = r(m[0]);
		const my = r(m[1]);
		d += `q${px - cx} ${py - cy} ${mx - cx} ${my - cy}`;
		cx = mx;
		cy = my;
	}
	if (closed) return `${d}z`;
	const end = simplified[simplified.length - 1]!;
	return `${d}l${r(end[0]) - cx} ${r(end[1]) - cy}`;
}

function buildContours(): string[] {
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
	const contours: string[] = [];
	const emberIndices = EMBER_LEVELS.map((down) => LEVELS - down).sort(
		(a, b) => a - b,
	);
	for (const l of emberIndices) {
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
		const emit = (chain: number[], closed: boolean) => {
			if (chain.length < 6) return;
			contours.push(smoothPath(chain.map(edgePoint), closed));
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

const EMBER = buildContours();

export function HeroBackdrop() {
	return (
		<div
			aria-hidden="true"
			className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
		>
			<div className="hero-blueprint" />
			<div className="hero-contours absolute inset-0">
				<img
					src="/home/hero-contours.svg"
					alt=""
					width={W}
					height={H}
					fetchPriority="high"
					decoding="async"
					className="hero-contours__map hero-contours__static"
				/>
				<svg
					className="hero-contours__map"
					viewBox={`0 0 ${W} ${H}`}
					preserveAspectRatio="xMidYMin slice"
					fill="none"
				>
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
