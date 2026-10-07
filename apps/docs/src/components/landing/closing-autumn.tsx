"use client";

import { useEffect, useRef } from "react";

import { usePlayback } from "./kit/use-playback";

type Point = readonly [number, number];

const INK = "#1d1a17";
const LEAF_COLORS = ["#ff5800", "#e2471f", "#c0301f", "#a3261c", "#d9822b"];

function mix(a: string, b: string, t: number): string {
	const channel = (hex: string, at: number) =>
		Number.parseInt(hex.slice(at, at + 2), 16);
	const out = [1, 3, 5].map((at) =>
		Math.round(channel(a, at) * (1 - t) + channel(b, at) * t)
			.toString(16)
			.padStart(2, "0"),
	);
	return `#${out.join("")}`;
}

const LEAF_BACKS = LEAF_COLORS.map((color) => mix(color, "#3b0f08", 0.3));
const LEAF_VEINS = LEAF_COLORS.map((color) => mix(color, INK, 0.45));

const fmt = ([x, y]: Point) => `${x.toFixed(1)} ${y.toFixed(1)}`;

/** A point at `offset` degrees clockwise from straight up. */
function polar(offset: number, radius: number): Point {
	const angle = ((offset - 90) * Math.PI) / 180;
	return [radius * Math.cos(angle), radius * Math.sin(angle)];
}

// A seven-lobed momiji in 100-unit space, body centred on the origin, stalk ending at (0, 30).
const LOBES: readonly Point[] = [
	[-112, 22],
	[-75, 36],
	[-38, 46],
	[0, 50],
	[38, 46],
	[75, 36],
	[112, 22],
];
const LEAF_BASE: Point = [0, 6];

function leafBody(): string {
	let d = `M${fmt(LEAF_BASE)}`;
	LOBES.forEach(([angle, length], index) => {
		const next = LOBES[index + 1];
		const width = 15;
		d += ` Q${fmt(polar(angle - width, length * 0.58))} ${fmt(polar(angle, length))}`;
		const sinus = next ? polar((angle + next[0]) / 2, 12) : LEAF_BASE;
		d += ` Q${fmt(polar(angle + width, length * 0.58))} ${fmt(sinus)}`;
	});
	return `${d}Z`;
}

const LEAF_BODY = leafBody();
const LEAF_RIBS = LOBES.map(
	([angle, length]) => `M0 4L${fmt(polar(angle, length * 0.82))}`,
).join("");
const LEAF_STEM = "M0 5Q3 18 -1 30";

interface Leaf {
	x: number;
	y: number;
	z: number;
	size: number;
	color: number;
	alpha: number;
	rot: number;
	sx: number;
	sy: number;
	age: number;
	vy: number;
	fall: number;
	sway: number;
	swayRate: number;
	phase: number;
	spin: number;
	rot0: number;
	flipRate: number;
	flipPhase: number;
	/** Set once the leaf lies on the ground: its height above the bottom edge and time left. */
	rest: { ground: number; left: number } | null;
}

const WIND = 4;
const REST_FADE = 2.5;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: number, b: number) => lerp(a, b, Math.random());

// Fractions of the section: x, y (or ground px for resting leaves), depth, rotation, flip, colour.
const STILL_AIR = [
	[0.07, 0.5, 0.7, 0.6, 0.8, 1],
	[0.18, 0.72, 0.4, -0.9, -0.5, 3],
	[0.86, 0.44, 0.8, 2.1, 0.9, 0],
	[0.93, 0.66, 0.5, -0.4, 0.35, 2],
	[0.24, 0.38, 0.3, 1.3, -0.8, 4],
	[0.78, 0.8, 0.6, 0.2, 0.7, 1],
] as const;
const STILL_REST = [
	[0.1, 10, 0.7, 0.4, 0.9, 0],
	[0.17, 6, 0.5, 2.2, -0.8, 2],
	[0.63, 14, 0.6, -1.1, 0.8, 3],
	[0.81, 8, 0.8, 0.9, 0.9, 4],
	[0.89, 12, 0.4, -2.4, -0.7, 1],
] as const;

function leafSize(z: number, small: boolean) {
	return lerp(22, 44, z) * (small ? 0.75 : 1);
}

function stillLeaf(
	[fx, fy, z, rot, sx, color]: readonly [
		number,
		number,
		number,
		number,
		number,
		number,
	],
	width: number,
	height: number,
	resting: boolean,
): Leaf {
	const small = width < 640;
	return {
		x: fx * width,
		y: resting ? height - fy : fy * height,
		z,
		size: leafSize(z, small),
		color,
		alpha: lerp(0.6, 0.95, z),
		rot,
		sx,
		sy: resting ? 0.6 : 0.9,
		age: 0,
		vy: 0,
		fall: 0,
		sway: 0,
		swayRate: 0,
		phase: 0,
		spin: 0,
		rot0: rot,
		flipRate: 0,
		flipPhase: 0,
		rest: resting ? { ground: fy, left: Number.POSITIVE_INFINITY } : null,
	};
}

interface Scene {
	resize(): void;
	play(): void;
	pause(): void;
	/** Stops and shows the fixed reduced-motion composition. */
	still(): void;
}

function createScene(canvas: HTMLCanvasElement): Scene {
	const context = canvas.getContext("2d");
	const body = new Path2D(LEAF_BODY);
	const ribs = new Path2D(LEAF_RIBS);
	const stem = new Path2D(LEAF_STEM);
	let width = 0;
	let height = 0;
	let leaves: Leaf[] = [];
	let still: Leaf[] = [];
	let mode: "motion" | "still" = "motion";
	let frame = 0;
	let last = 0;
	let cooldown = 0;

	const small = () => width < 640;
	const airTarget = () => (width < 640 ? 8 : width < 1024 ? 12 : 16);
	const restTarget = () => (width < 640 ? 4 : 7);

	function spawn(scattered: boolean) {
		const z = Math.random();
		const fall = lerp(18, 42, z);
		const leaf: Leaf = {
			x: Math.random() * width,
			y: scattered ? between(0.05, 0.85) * height : between(-60, -20),
			z,
			size: leafSize(z, small()),
			color: Math.floor(Math.random() * LEAF_COLORS.length),
			alpha: 0,
			rot: 0,
			sx: 1,
			sy: 1,
			age: scattered ? between(2, 10) : 0,
			vy: scattered ? fall : 0,
			fall,
			sway: between(18, 46),
			swayRate: between(0.5, 1.1),
			phase: Math.random() * Math.PI * 2,
			spin: between(-0.25, 0.25),
			rot0: Math.random() * Math.PI * 2,
			flipRate: between(0.6, 1.6),
			flipPhase: Math.random() * Math.PI * 2,
			rest: null,
		};
		const at = leaves.findIndex((other) => other.z > z);
		leaves.splice(at === -1 ? leaves.length : at, 0, leaf);
	}

	function step(dt: number) {
		let airborne = 0;
		let resting = 0;
		for (const leaf of leaves) {
			leaf.age += dt;
			const base = lerp(0.6, 0.95, leaf.z);
			if (leaf.rest) {
				resting++;
				leaf.rest.left -= dt;
				leaf.sx +=
					(Math.sign(leaf.sx || 1) * Math.max(0.7, Math.abs(leaf.sx)) -
						leaf.sx) *
					Math.min(1, dt * 4);
				leaf.sy += (0.6 - leaf.sy) * Math.min(1, dt * 4);
				leaf.alpha = base * Math.min(1, leaf.rest.left / REST_FADE);
				continue;
			}
			airborne++;
			const wave = leaf.age * leaf.swayRate + leaf.phase;
			leaf.vy += (leaf.fall - leaf.vy) * Math.min(1, dt * 0.6);
			leaf.y += leaf.vy * dt;
			leaf.x +=
				(WIND + leaf.sway * leaf.swayRate * Math.cos(wave)) *
				dt *
				Math.min(1, leaf.age / 2);
			leaf.rot = leaf.rot0 + leaf.spin * leaf.age + 0.6 * Math.sin(wave);
			leaf.sx = Math.cos(leaf.age * leaf.flipRate + leaf.flipPhase);
			leaf.sy =
				0.82 + 0.18 * Math.cos(leaf.age * leaf.flipRate * 0.7 + leaf.phase);
			leaf.alpha = base * Math.min(1, leaf.age / 1.2);
			const ground = between(6, 22);
			if (leaf.y >= height - ground) {
				if (resting < restTarget() && Math.random() < 0.7) {
					leaf.rest = { ground, left: between(9, 16) + REST_FADE };
					resting++;
				}
			}
		}
		leaves = leaves.filter(
			(leaf) =>
				(leaf.rest ? leaf.rest.left > 0 : leaf.y < height + 40) &&
				leaf.x > -60 &&
				leaf.x < width + 60,
		);
		cooldown -= dt;
		if (airborne < airTarget() && cooldown <= 0) {
			spawn(false);
			cooldown = between(1, 2.4);
		}
	}

	function paint(leaf: Leaf) {
		if (!context) return;
		const scale = leaf.size / 100;
		context.save();
		context.globalAlpha = leaf.alpha;
		context.translate(leaf.x, leaf.rest ? height - leaf.rest.ground : leaf.y);
		context.rotate(leaf.rot);
		context.scale(leaf.sx * scale, leaf.sy * scale);
		const back = leaf.sx < 0;
		context.fillStyle = (back ? LEAF_BACKS : LEAF_COLORS)[leaf.color] ?? INK;
		context.fill(body);
		context.strokeStyle = LEAF_VEINS[leaf.color] ?? INK;
		context.lineCap = "round";
		context.lineWidth = 2.4;
		context.stroke(stem);
		context.globalAlpha = leaf.alpha * 0.45;
		context.lineWidth = 1.4;
		context.stroke(ribs);
		context.restore();
	}

	function draw() {
		if (!context) return;
		context.clearRect(0, 0, width, height);
		const list = mode === "still" ? still : leaves;
		for (const leaf of list) if (leaf.rest) paint(leaf);
		for (const leaf of list) if (!leaf.rest) paint(leaf);
	}

	function tick(now: number) {
		step(Math.min(0.05, (now - last) / 1000));
		last = now;
		draw();
		frame = requestAnimationFrame(tick);
	}

	return {
		resize() {
			const parent = canvas.parentElement;
			if (!parent) return;
			const first = width === 0;
			width = parent.clientWidth;
			height = parent.clientHeight;
			const ratio = Math.min(2, window.devicePixelRatio || 1);
			canvas.width = Math.round(width * ratio);
			canvas.height = Math.round(height * ratio);
			context?.setTransform(ratio, 0, 0, ratio, 0, 0);
			still = [
				...STILL_REST.map((leaf) => stillLeaf(leaf, width, height, true)),
				...STILL_AIR.slice(0, small() ? 4 : undefined).map((leaf) =>
					stillLeaf(leaf, width, height, false),
				),
			];
			if (first) {
				for (let index = 0; index < Math.round(airTarget() * 0.6); index++)
					spawn(true);
				step(0);
			}
			draw();
		},
		play() {
			mode = "motion";
			if (frame) return;
			last = performance.now();
			frame = requestAnimationFrame(tick);
		},
		pause() {
			cancelAnimationFrame(frame);
			frame = 0;
		},
		still() {
			this.pause();
			mode = "still";
			draw();
		},
	};
}

/** Momiji drifting down over the closing photo; a still frame under reduced motion. */
export function ClosingAutumn() {
	const rootRef = useRef<HTMLDivElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const sceneRef = useRef<Scene>(null);
	const { active, reduced } = usePlayback(rootRef);

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const scene = createScene(canvas);
		sceneRef.current = scene;
		const observer = new ResizeObserver(() => scene.resize());
		if (canvas.parentElement) observer.observe(canvas.parentElement);
		scene.resize();
		return () => {
			observer.disconnect();
			scene.pause();
			sceneRef.current = null;
		};
	}, []);

	useEffect(() => {
		const scene = sceneRef.current;
		if (!scene) return;
		if (reduced) {
			scene.still();
			return;
		}
		const sync = () =>
			active && !document.hidden ? scene.play() : scene.pause();
		sync();
		document.addEventListener("visibilitychange", sync);
		return () => {
			document.removeEventListener("visibilitychange", sync);
			scene.pause();
		};
	}, [active, reduced]);

	return (
		<div
			ref={rootRef}
			aria-hidden="true"
			className="pointer-events-none absolute inset-0"
		>
			<canvas ref={canvasRef} className="absolute inset-0 size-full" />
		</div>
	);
}
