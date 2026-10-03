import {
	HUB_CORE,
	HUB_HEIGHT,
	HUB_WIDTH,
	PLUGINS,
	type PluginId,
} from "./plugins-model";

type Point = readonly [number, number];

const ORANGE = "#ff5800";
const TOP = "#1b1b1f";
const LEFT = "#131316";
const RIGHT = "#17171b";
const RAISED = "#2b2b34";
const STROKE = "#3b3440";
const SQ = 0.577;

function diamond(half: number): [Point, Point, Point, Point] {
	const w = half * Math.SQRT2;
	const h = w * SQ;
	return [
		[0, -h],
		[w, 0],
		[0, h],
		[-w, 0],
	];
}

function prism(half: number, t: number) {
	const [top, right, bottom, left] = diamond(half);
	const down = (p: Point): Point => [p[0], p[1] + t];
	return {
		top: [top, right, bottom, left],
		leftFace: [left, bottom, down(bottom), down(left)],
		rightFace: [bottom, right, down(right), down(bottom)],
		hexagon: [top, right, down(right), down(bottom), down(left), left],
		baseEdge: [down(left), down(bottom), down(right)],
	};
}

const pts = (points: readonly Point[]) =>
	points.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");

const TILE = prism(38, 12);
const TILE_SLOT = diamond(14);
const CORE = prism(66, 20);
const CORE_INSET = diamond(40);
const CORE_CHIP = diamond(13);

function Halo({
	points,
	layers,
	closed = true,
}: {
	points: readonly Point[];
	layers: readonly (readonly [number, number])[];
	closed?: boolean;
}) {
	const Outline = closed ? "polygon" : "polyline";
	return layers.map(([width, alpha]) => (
		<Outline
			key={width}
			points={pts(points)}
			fill="none"
			stroke={ORANGE}
			strokeOpacity={alpha / 255}
			strokeWidth={width}
			strokeLinejoin="round"
		/>
	));
}

function Tile({ at, lit }: { at: Point; lit: boolean }) {
	return (
		<g transform={`translate(${at[0]} ${at[1]})`}>
			<polygon points={pts(TILE.leftFace)} fill={LEFT} stroke={STROKE} />
			<polygon points={pts(TILE.rightFace)} fill={RIGHT} stroke={STROKE} />
			<polygon points={pts(TILE.top)} fill={TOP} stroke={STROKE} />
			<polygon points={pts(TILE_SLOT)} fill={RAISED} />
			{lit ? (
				<>
					<Halo
						points={TILE.top}
						layers={[
							[12, 0x10],
							[7, 0x22],
							[4, 0x40],
						]}
					/>
					<polygon
						points={pts(TILE.top)}
						fill="none"
						stroke={ORANGE}
						strokeWidth={1.5}
						strokeLinejoin="round"
					/>
					<polygon points={pts(TILE_SLOT)} fill={ORANGE} />
				</>
			) : null}
		</g>
	);
}

function Core() {
	return (
		<g transform={`translate(${HUB_CORE[0]} ${HUB_CORE[1]})`}>
			<g opacity={0.45}>
				<Halo
					points={CORE.hexagon}
					layers={[
						[34, 0x10],
						[22, 0x1c],
						[12, 0x30],
						[5, 0x60],
					]}
				/>
			</g>
			<polygon
				points={pts(CORE.leftFace)}
				fill="url(#plugins-core-left)"
				stroke={STROKE}
			/>
			<polygon
				points={pts(CORE.rightFace)}
				fill="url(#plugins-core-right)"
				stroke={STROKE}
			/>
			<polyline
				points={pts(CORE.baseEdge)}
				fill="none"
				stroke={ORANGE}
				opacity={0.55}
			/>
			<polygon
				points={pts(CORE.top)}
				fill="url(#plugins-core-top)"
				stroke={ORANGE}
				strokeWidth={1.5}
				strokeLinejoin="round"
			/>
			<polygon points={pts(CORE_INSET)} fill={LEFT} stroke={STROKE} />
			<g opacity={0.5}>
				<Halo
					points={CORE_CHIP}
					layers={[
						[16, 0x14],
						[9, 0x2a],
						[4, 0x50],
					]}
				/>
			</g>
			<polygon points={pts(CORE_CHIP)} fill={ORANGE} opacity={0.85} />
		</g>
	);
}

export function PluginsPoster({
	enabled,
	className,
}: {
	enabled: ReadonlySet<PluginId>;
	className?: string;
}) {
	const coreW = 66 * Math.SQRT2;
	const items = [
		...PLUGINS.map((plugin) => ({
			y: plugin.on[1],
			node: (
				<Tile
					key={plugin.id}
					at={enabled.has(plugin.id) ? plugin.on : plugin.off}
					lit={enabled.has(plugin.id)}
				/>
			),
		})),
		{ y: HUB_CORE[1], node: <Core key="core" /> },
	].sort((a, b) => a.y - b.y);

	return (
		<svg
			aria-hidden="true"
			viewBox={`0 0 ${HUB_WIDTH} ${HUB_HEIGHT}`}
			className={className}
		>
			<defs>
				<radialGradient
					id="plugins-core-top"
					gradientUnits="userSpaceOnUse"
					cx="0"
					cy="0"
					r={coreW}
				>
					<stop offset="0" stopColor={RAISED} />
					<stop offset="1" stopColor={TOP} />
				</radialGradient>
				{(
					[
						["plugins-core-left", LEFT],
						["plugins-core-right", RIGHT],
					] as const
				).map(([id, color]) => (
					<linearGradient
						key={id}
						id={id}
						gradientUnits="userSpaceOnUse"
						x1="0"
						y1="0"
						x2="0"
						y2={coreW * SQ + 20}
					>
						<stop offset="0" stopColor={color} />
						<stop offset="1" stopColor="#0e0e10" />
					</linearGradient>
				))}
			</defs>
			{PLUGINS.map((plugin) => {
				const lit = enabled.has(plugin.id);
				const [x, y] = lit ? plugin.on : plugin.off;
				const line = `M${HUB_CORE[0]} ${HUB_CORE[1]}L${x} ${y}`;
				return lit ? (
					<g key={plugin.id}>
						<path
							d={line}
							stroke={ORANGE}
							strokeOpacity={0.18}
							strokeWidth={6}
						/>
						<path d={line} stroke={ORANGE} strokeWidth={1.5} />
					</g>
				) : (
					<path key={plugin.id} d={line} stroke={STROKE} />
				);
			})}
			{items.map((item) => item.node)}
		</svg>
	);
}
