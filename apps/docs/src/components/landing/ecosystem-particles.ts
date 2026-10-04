/** Palette entries that follow the band's text colours instead of a fixed brand hex. */
const FOREGROUND_TOKEN = "fg";
const MUTED_TOKEN = "muted";

const MAX_DPR = 2;
const MAX_STEP_MS = 50;
const FADE_IN_MS = 380;
const FADE_OUT_MS = 280;
/** Clerk-style dot matrix: a regular grid of small square dots that is densest at the top of the tile. */
const PITCH_PX = 5;
const DOT_PX = 1.5;
/** Share of grid points lit, the same across the whole tile. */
const DENSITY = 0.7;
const EDGE_FADE_PX = 6;

interface Dot {
	x: number;
	y: number;
	/** 0 at the top edge to 1 at the bottom; times the top-down reveal on hover. */
	depth: number;
	phase: number;
	speed: number;
	alpha: number;
}

interface TileField {
	tile: HTMLElement;
	active: boolean;
	intensity: number;
	left: number;
	top: number;
	width: number;
	height: number;
	/** Dots grouped by colour so each frame sets fillStyle once per colour. */
	groups: { color: string; dots: Dot[] }[];
}

export interface ParticleField {
	activate(tile: HTMLElement): void;
	deactivate(tile: HTMLElement): void;
	clear(): void;
	dispose(): void;
}

function easeOutCubic(t: number) {
	return 1 - (1 - t) ** 3;
}

function smoothstep(edge0: number, edge1: number, x: number) {
	const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
	return t * t * (3 - 2 * t);
}

function resolvePalette(tile: HTMLElement): string[] {
	const tokens = (tile.dataset.palette ?? "").split(/\s+/).filter(Boolean);
	const outline = tile.querySelector<HTMLElement>("[data-logo-outline]");
	const foreground = getComputedStyle(tile).color;
	const muted = outline ? getComputedStyle(outline).color : foreground;
	const colors = tokens.map((token) =>
		token === FOREGROUND_TOKEN
			? foreground
			: token === MUTED_TOKEN
				? muted
				: token,
	);
	return colors.length > 0 ? colors : [foreground];
}

/** Rect of `el` in layout coordinates relative to `root`, ignoring CSS transforms. */
function layoutRect(el: HTMLElement, root: HTMLElement) {
	let left = 0;
	let top = 0;
	let node: HTMLElement | null = el;
	while (node && node !== root) {
		left += node.offsetLeft;
		top += node.offsetTop;
		const parent: Element | null = node.offsetParent;
		if (!(parent instanceof HTMLElement) || !root.contains(parent)) break;
		node = parent;
	}
	return { left, top, width: el.offsetWidth, height: el.offsetHeight };
}

function buildField(tile: HTMLElement, root: HTMLElement): TileField {
	const box = layoutRect(tile, root);
	const colors = resolvePalette(tile);
	const groups = colors.map((color) => ({ color, dots: new Array<Dot>() }));
	const columns = Math.floor(box.width / PITCH_PX);
	const rows = Math.floor(box.height / PITCH_PX);
	const offsetX = (box.width - (columns - 1) * PITCH_PX) / 2;
	const offsetY = (box.height - (rows - 1) * PITCH_PX) / 2;
	for (let row = 0; row < rows; row += 1) {
		const depth = rows > 1 ? row / (rows - 1) : 0;
		for (let column = 0; column < columns; column += 1) {
			if (Math.random() > DENSITY) continue;
			const group = groups[Math.floor(Math.random() * groups.length)];
			group?.dots.push({
				x: offsetX + column * PITCH_PX,
				y: offsetY + row * PITCH_PX,
				depth,
				phase: Math.random() * Math.PI * 2,
				speed: 1.2 + Math.random() * 2.4,
				alpha: 0.35 + Math.random() * 0.65,
			});
		}
	}
	return {
		tile,
		active: true,
		intensity: 0,
		left: box.left,
		top: box.top,
		width: box.width,
		height: box.height,
		groups,
	};
}

/**
 * Draws a twinkling dot matrix inside whichever tiles of `root` are active, on one canvas that
 * covers the grid. The animation frame loop only runs while a tile is active or fading out,
 * the grid is on screen and the document is visible.
 */
export function createParticleField(
	root: HTMLElement,
	canvas: HTMLCanvasElement,
): ParticleField {
	const context = canvas.getContext("2d");
	const fields = new Map<HTMLElement, TileField>();
	let frame = 0;
	let last = 0;
	let dpr = 1;
	let onScreen = false;

	function resize() {
		dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
		const width = Math.round(root.clientWidth * dpr);
		const height = Math.round(root.clientHeight * dpr);
		if (canvas.width !== width || canvas.height !== height) {
			canvas.width = width;
			canvas.height = height;
		}
	}

	function draw(field: TileField, seconds: number) {
		if (!context) return;
		const visibility = easeOutCubic(field.intensity);
		// The reveal sweeps from the top edge down as the tile fades in.
		const sweep = visibility * 1.4;
		const size = Math.max(1, Math.round(DOT_PX * dpr));
		for (const group of field.groups) {
			context.fillStyle = group.color;
			for (const dot of group.dots) {
				const reveal = smoothstep(dot.depth - 0.25, dot.depth + 0.05, sweep);
				if (reveal <= 0) continue;
				const twinkle = 0.55 + 0.45 * Math.sin(seconds * dot.speed + dot.phase);
				const edge = Math.min(
					dot.x,
					dot.y,
					field.width - dot.x,
					field.height - dot.y,
				);
				const alpha =
					dot.alpha *
					twinkle *
					reveal *
					visibility *
					smoothstep(0, EDGE_FADE_PX, edge);
				if (alpha <= 0.02) continue;
				context.globalAlpha = alpha;
				context.fillRect(
					Math.round((field.left + dot.x) * dpr - size / 2),
					Math.round((field.top + dot.y) * dpr - size / 2),
					size,
					size,
				);
			}
		}
		context.globalAlpha = 1;
	}

	function tick(now: number) {
		frame = 0;
		const step = Math.min(now - last, MAX_STEP_MS);
		last = now;
		if (context) context.clearRect(0, 0, canvas.width, canvas.height);
		const seconds = now / 1000;
		for (const [tile, field] of fields) {
			if (field.active) {
				field.intensity = Math.min(1, field.intensity + step / FADE_IN_MS);
			} else {
				field.intensity = Math.max(0, field.intensity - step / FADE_OUT_MS);
			}
			if (field.intensity <= 0 && !field.active) {
				fields.delete(tile);
				continue;
			}
			draw(field, seconds);
		}
		if (fields.size > 0) frame = requestAnimationFrame(tick);
	}

	function start() {
		if (frame || fields.size === 0 || !onScreen || document.hidden) return;
		last = performance.now();
		frame = requestAnimationFrame(tick);
	}

	function stop() {
		if (frame) cancelAnimationFrame(frame);
		frame = 0;
	}

	function clear() {
		stop();
		fields.clear();
		if (context) context.clearRect(0, 0, canvas.width, canvas.height);
	}

	const observer = new IntersectionObserver(([entry]) => {
		onScreen = entry?.isIntersecting ?? false;
		if (onScreen) start();
		else stop();
	});
	observer.observe(root);

	function onVisibilityChange() {
		if (document.hidden) stop();
		else start();
	}
	document.addEventListener("visibilitychange", onVisibilityChange);

	return {
		activate(tile) {
			const existing = fields.get(tile);
			if (existing) {
				existing.active = true;
			} else {
				if (fields.size === 0) resize();
				fields.set(tile, buildField(tile, root));
			}
			start();
		},
		deactivate(tile) {
			const field = fields.get(tile);
			if (field) field.active = false;
		},
		clear,
		dispose() {
			clear();
			observer.disconnect();
			document.removeEventListener("visibilitychange", onVisibilityChange);
		},
	};
}
