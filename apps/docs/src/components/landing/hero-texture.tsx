"use client";

import { useEffect, useRef, useState } from "react";

import { cn, usePlayback } from "@/components/landing/kit/client";

const VERTEX = `
attribute vec2 a_position;
void main() {
	gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

const FRAGMENT = `
precision highp float;
uniform vec2 u_resolution;
uniform float u_time;

float hash(vec2 p) {
	p = fract(p * vec2(123.34, 456.21));
	p += dot(p, p + 45.32);
	return fract(p.x * p.y);
}

float noise(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	vec2 u = f * f * (3.0 - 2.0 * f);
	return mix(
		mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
		mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
		u.y
	);
}

float fbm(vec2 p) {
	float value = 0.0;
	float amplitude = 0.5;
	mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
	for (int i = 0; i < 5; i++) {
		value += amplitude * noise(p);
		p = m * p;
		amplitude *= 0.5;
	}
	return value;
}

vec3 ramp(float v) {
	vec3 ember = vec3(0.09, 0.025, 0.012);
	vec3 deep = vec3(0.52, 0.10, 0.0);
	vec3 brand = vec3(1.0, 0.345, 0.0);
	vec3 hot = vec3(1.0, 0.68, 0.4);
	vec3 color = mix(ember, deep, smoothstep(0.0, 0.38, v));
	color = mix(color, brand, smoothstep(0.32, 0.7, v));
	return mix(color, hot, smoothstep(0.78, 1.0, v));
}

void main() {
	vec2 n = gl_FragCoord.xy / u_resolution;
	vec2 uv = gl_FragCoord.xy / max(u_resolution.y, 1.0);
	float t = u_time * 0.045;
	float c = cos(0.6);
	float s = sin(0.6);
	vec2 p = mat2(c, -s, s, c) * (uv - vec2(0.2, 0.1));
	vec2 warp = vec2(
		fbm(p * 1.4 + vec2(0.0, t)),
		fbm(p * 1.4 + vec2(4.1, 2.7) - vec2(t * 0.8, 0.0))
	);
	float rays = fbm(vec2(p.x * 0.4, p.y * 13.0) + warp * vec2(0.8, 1.8) + vec2(t * 1.6, 0.0));
	float fine = noise(vec2(p.x * 1.0, p.y * 90.0) + warp * 8.0 + vec2(t * 3.0, 0.0));
	float body = fbm(p * 1.6 + warp * 1.4 - vec2(t, 0.0));
	float v = body * 0.55 + rays * 0.85 + fine * 0.18 - 0.38;
	v = smoothstep(0.0, 0.85, v);
	v += pow(smoothstep(0.62, 0.86, rays), 2.0) * 0.32;
	v += smoothstep(1.0, 0.0, distance(n, vec2(1.0, 1.0))) * 0.22;
	v *= mix(0.5, 1.0, smoothstep(0.0, 1.0, n.x + n.y * 0.6));
	vec3 color = ramp(clamp(v, 0.0, 1.0));
	gl_FragColor = vec4(color, 1.0);
}
`;

const MAX_SCALE = 0.75;
const FRAME_MS = 1000 / 30;
const SLOW_FRAME_MS = 120;
const SLOW_FRAME_LIMIT = 10;
const SLOW_WARMUP_MS = 1500;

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

interface Renderer {
	resize(): void;
	draw(seconds: number): void;
	dispose(): void;
}

function createRenderer(canvas: HTMLCanvasElement): Renderer | null {
	const gl = canvas.getContext("webgl", {
		alpha: false,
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

	return {
		resize() {
			const scale = Math.min(window.devicePixelRatio || 1, MAX_SCALE);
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

const START_SECONDS = 40;

const GRAIN = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix values='1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 0 0 0 0 1'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")`;

const FALLBACK = [
	"repeating-linear-gradient(146deg, transparent 0 48px, rgb(255 170 100 / 0.16) 76px, transparent 104px, rgb(50 8 0 / 0.22) 150px, transparent 190px)",
	"radial-gradient(120% 90% at 95% 5%, rgb(255 190 130 / 0.75), transparent 45%)",
	"radial-gradient(90% 70% at 70% 40%, rgb(255 88 0 / 0.95), transparent 70%)",
	"linear-gradient(155deg, #8a2300 0%, #ff5800 45%, #a32a00 75%, #2a0c02 100%)",
].join(", ");

export function HeroTexture() {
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

		const observer = new ResizeObserver(() => {
			rendererRef.current?.resize();
			rendererRef.current?.draw(elapsedRef.current);
		});
		observer.observe(canvas);
		const onLost = (event: Event) => {
			event.preventDefault();
			rendererRef.current = null;
			setReady(false);
		};
		canvas.addEventListener("webglcontextlost", onLost);
		canvas.addEventListener("webglcontextrestored", start);
		return () => {
			observer.disconnect();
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
			data-texture-state={
				playing ? "playing" : !ready ? "fallback" : tooSlow ? "slow" : "paused"
			}
			className="absolute inset-0 bg-[#2a0c02]"
			style={{ backgroundImage: FALLBACK }}
		>
			<canvas
				ref={canvasRef}
				className={cn(
					"absolute inset-0 size-full transition-opacity duration-700",
					ready ? "opacity-100" : "opacity-0",
				)}
			/>
			<div
				className="absolute inset-0 opacity-35 mix-blend-overlay"
				style={{ backgroundImage: GRAIN }}
			/>
		</div>
	);
}
