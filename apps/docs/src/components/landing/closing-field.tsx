"use client";

import { useEffect, useRef, useState } from "react";

import { cn, usePlayback } from "@/components/landing/kit/client";

const VERTEX = `
attribute vec2 a_position;
void main() {
	gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

// A dot grid in CSS pixels; soft bands of light travel through it from three directions,
// lifting dots from the dim ink colour to Senly orange. The centre stays mostly dark.
const FRAGMENT = `
precision mediump float;
uniform vec2 u_resolution;
uniform float u_time;
uniform float u_scale;
uniform vec3 u_ink;

const float GRID = 14.0;
const float RADIUS = 1.2;
const vec3 ORANGE = vec3(1.0, 0.345, 0.0);

float band(vec2 p, vec2 dir, float wavelength, float speed, float width, float t) {
	vec2 d = normalize(dir);
	vec2 across = vec2(-d.y, d.x);
	float s = dot(p, d) + 40.0 * sin(dot(p, across) / 260.0 + t * 0.3) - t * speed;
	float x = (fract(s / wavelength) - 0.5) * wavelength / width;
	return exp(-x * x);
}

float hash(vec2 id) {
	return fract(sin(dot(id, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
	vec2 size = u_resolution / u_scale;
	vec2 p = gl_FragCoord.xy / u_scale;
	vec2 id = floor(p / GRID);
	vec2 centre = (id + 0.5) * GRID;

	float energy = band(centre, vec2(1.0, 0.35), 1100.0, 110.0, 120.0, u_time)
		+ band(centre, vec2(-0.6, 1.0), 900.0, 80.0, 90.0, u_time + 3.0)
		+ 0.8 * band(centre, vec2(0.2, -1.0), 1300.0, 120.0, 150.0, u_time + 7.0);
	energy = clamp(energy, 0.0, 1.0) * (0.55 + 0.45 * hash(id));

	// Keep the light away from the copy: an elliptical quiet zone over the text block.
	vec2 q = (centre - size * 0.5) / (size * vec2(0.44, 0.6));
	energy *= mix(0.08, 1.0, smoothstep(0.4, 1.15, length(q)));

	float radius = RADIUS + 0.4 * energy;
	float edge = 0.75 / u_scale;
	float coverage = 1.0 - smoothstep(radius - edge, radius + edge, length(p - centre));
	float alpha = mix(0.12, 0.9, energy) * coverage;
	vec3 color = mix(u_ink, ORANGE, smoothstep(0.05, 0.6, energy));
	gl_FragColor = vec4(color * alpha, alpha);
}
`;

const MAX_SCALE = 2;
const FRAME_MS = 1000 / 30;
const SLOW_FRAME_MS = 120;
const SLOW_FRAME_LIMIT = 10;
const SLOW_WARMUP_MS = 1500;
const START_SECONDS = 4;

function compile(gl: WebGLRenderingContext, type: number, source: string) {
	const shader = gl.createShader(type);
	if (!shader) return null;
	gl.shaderSource(shader, source);
	gl.compileShader(shader);
	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
		gl.deleteShader(shader);
		return null;
	}
	return shader;
}

/** The band's foreground as 0-1 sRGB, so dots read on either theme's surface. */
function inkOf(element: Element): [number, number, number] {
	// Painting one pixel converts any CSS colour space (oklch tokens included) to sRGB.
	const context = document.createElement("canvas").getContext("2d");
	if (!context) return [1, 1, 1];
	context.fillStyle = getComputedStyle(element).color;
	context.fillRect(0, 0, 1, 1);
	const [r = 255, g = 255, b = 255] = context.getImageData(0, 0, 1, 1).data;
	return [r / 255, g / 255, b / 255];
}

interface Renderer {
	resize(): void;
	draw(seconds: number): void;
	dispose(): void;
}

function createRenderer(canvas: HTMLCanvasElement): Renderer | null {
	const gl = canvas.getContext("webgl", {
		alpha: true,
		premultipliedAlpha: true,
		antialias: false,
		depth: false,
		stencil: false,
		powerPreference: "low-power",
		preserveDrawingBuffer: true,
	});
	if (!gl) return null;
	const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
	const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
	const program = gl.createProgram();
	if (!vertex || !fragment || !program) return null;
	gl.attachShader(program, vertex);
	gl.attachShader(program, fragment);
	gl.linkProgram(program);
	if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
	gl.useProgram(program);

	const buffer = gl.createBuffer();
	gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
	gl.bufferData(
		gl.ARRAY_BUFFER,
		new Float32Array([-1, -1, 3, -1, -1, 3]),
		gl.STATIC_DRAW,
	);
	const position = gl.getAttribLocation(program, "a_position");
	gl.enableVertexAttribArray(position);
	gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

	const resolution = gl.getUniformLocation(program, "u_resolution");
	const time = gl.getUniformLocation(program, "u_time");
	const scaleUniform = gl.getUniformLocation(program, "u_scale");
	const ink = gl.getUniformLocation(program, "u_ink");
	let scale = 1;

	return {
		resize() {
			scale = Math.min(window.devicePixelRatio || 1, MAX_SCALE);
			gl.uniform3fv(ink, inkOf(canvas));
			const width = Math.max(1, Math.round(canvas.clientWidth * scale));
			const height = Math.max(1, Math.round(canvas.clientHeight * scale));
			if (canvas.width === width && canvas.height === height) return;
			canvas.width = width;
			canvas.height = height;
			gl.viewport(0, 0, width, height);
		},
		draw(seconds: number) {
			gl.uniform2f(resolution, canvas.width, canvas.height);
			gl.uniform1f(time, seconds);
			gl.uniform1f(scaleUniform, scale);
			gl.drawArrays(gl.TRIANGLES, 0, 3);
		},
		dispose() {
			gl.deleteBuffer(buffer);
			gl.deleteProgram(program);
			gl.deleteShader(vertex);
			gl.deleteShader(fragment);
		},
	};
}

/** A calm dot grid with slow waves of orange light; a still frame under reduced motion. */
export function ClosingField() {
	const rootRef = useRef<HTMLDivElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const rendererRef = useRef<Renderer | null>(null);
	const elapsedRef = useRef(START_SECONDS);
	const [ready, setReady] = useState(false);
	const [hidden, setHidden] = useState(false);
	const [tooSlow, setTooSlow] = useState(false);
	const { active, reduced } = usePlayback(rootRef);
	const [wasActive, setWasActive] = useState(active);

	if (active !== wasActive) {
		setWasActive(active);
		if (active) setTooSlow(false);
	}

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const start = () => {
			const renderer = createRenderer(canvas);
			rendererRef.current = renderer;
			if (!renderer) return;
			renderer.resize();
			renderer.draw(elapsedRef.current);
			setReady(true);
		};
		start();

		const redraw = () => {
			rendererRef.current?.resize();
			rendererRef.current?.draw(elapsedRef.current);
		};
		const observer = new ResizeObserver(redraw);
		observer.observe(canvas);
		// The band flips theme with the page, so the dots' ink colour follows the root class.
		const themeObserver = new MutationObserver(redraw);
		themeObserver.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["class"],
		});
		const onLost = (event: Event) => {
			event.preventDefault();
			rendererRef.current = null;
			setReady(false);
		};
		canvas.addEventListener("webglcontextlost", onLost);
		canvas.addEventListener("webglcontextrestored", start);
		return () => {
			observer.disconnect();
			themeObserver.disconnect();
			canvas.removeEventListener("webglcontextlost", onLost);
			canvas.removeEventListener("webglcontextrestored", start);
			rendererRef.current?.dispose();
			rendererRef.current = null;
			setReady(false);
		};
	}, []);

	useEffect(() => {
		const update = () => {
			const isHidden = document.visibilityState === "hidden";
			setHidden(isHidden);
			if (!isHidden) setTooSlow(false);
		};
		update();
		document.addEventListener("visibilitychange", update);
		return () => document.removeEventListener("visibilitychange", update);
	}, []);

	const playing = ready && active && !reduced && !hidden && !tooSlow;

	useEffect(() => {
		if (!playing) return;
		let frame = 0;
		const startedAt = performance.now();
		let last = startedAt;
		let slowFrames = 0;
		const tick = (now: number) => {
			frame = requestAnimationFrame(tick);
			const delta = now - last;
			if (delta < FRAME_MS) return;
			last = now;
			// Software-rendered WebGL can't hold the frame rate; keep the still frame until the
			// section re-enters or the tab returns. The warm-up skips hydration jank.
			const counted = now - startedAt > SLOW_WARMUP_MS && delta > SLOW_FRAME_MS;
			slowFrames = counted ? slowFrames + 1 : 0;
			if (slowFrames >= SLOW_FRAME_LIMIT) {
				cancelAnimationFrame(frame);
				setTooSlow(true);
				return;
			}
			elapsedRef.current += Math.min(delta, 100) / 1000;
			rendererRef.current?.draw(elapsedRef.current);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [playing]);

	return (
		<div
			ref={rootRef}
			aria-hidden="true"
			data-field-state={
				playing ? "playing" : !ready ? "fallback" : tooSlow ? "slow" : "paused"
			}
			className="pointer-events-none absolute inset-0 -z-10 text-fd-foreground"
		>
			{/* Without WebGL the grid still shows, just without the waves. */}
			<div
				className={cn(
					"absolute inset-0 bg-[radial-gradient(circle,currentColor_1.2px,transparent_1.6px)] bg-[size:14px_14px] transition-opacity duration-700",
					ready ? "opacity-0" : "opacity-[0.12]",
				)}
			/>
			<canvas
				ref={canvasRef}
				className={cn(
					"absolute inset-0 size-full transition-opacity duration-700",
					ready ? "opacity-100" : "opacity-0",
				)}
			/>
		</div>
	);
}
