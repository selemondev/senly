"use client";

import {
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
	type PointerEvent,
} from "react";

import { cn } from "@/components/landing/kit/cn";
import { usePlayback } from "@/components/landing/kit/use-playback";

import {
	FRAME_HEIGHT,
	FRAME_WIDTH,
	playReference,
} from "./reference-autopilot";
import { DEMO_REFERENCE_URL, SHOTS } from "./shots";
import { StudioWindow } from "./window";

const DEMO_SOURCE = "senly-studio-demo";
// The demo posts progress while it boots; this long without a message means it stalled.
const STALL_MS = 45_000;
/** Below this width the scaled Reference is too small to read, so the screenshot stays. */
const MIN_STAGE_WIDTH = 480;
/** Focus that lands this soon after a real key or pointer press was put there by the visitor. */
const VISITOR_FOCUS_MS = 100;
const FINE_POINTER = "(hover: hover) and (pointer: fine)";

type FramePhase = "loading" | "ready" | "failed";

function subscribeVisibility(listener: () => void) {
	document.addEventListener("visibilitychange", listener);
	return () => document.removeEventListener("visibilitychange", listener);
}

function subscribePointer(listener: () => void) {
	const query = window.matchMedia(FINE_POINTER);
	query.addEventListener("change", listener);
	return () => query.removeEventListener("change", listener);
}

/**
 * The API Reference, live, in a window: a cursor lists customers, creates one and streams its events. The
 * screenshot shows until the Reference has loaded, and stays on touch screens, narrow windows and under
 * reduced motion. Hovering or moving focus into the window hands the Reference to the visitor.
 */
export function ReferenceDemo() {
	const stageRef = useRef<HTMLDivElement>(null);
	const frameRef = useRef<HTMLIFrameElement>(null);
	const cursorRef = useRef<HTMLDivElement>(null);
	const held = useRef({ pointer: false, focus: false });
	const lastInput = useRef(Number.NEGATIVE_INFINITY);
	const [near, setNear] = useState(false);
	const [wide, setWide] = useState(false);
	const [phase, setPhase] = useState<FramePhase>("loading");
	const [hovering, setHovering] = useState(false);
	const [focused, setFocused] = useState(false);
	const [run, setRun] = useState(0);
	const { active: onScreen, reduced } = usePlayback(stageRef);
	const pageVisible = useSyncExternalStore(
		subscribeVisibility,
		() => document.visibilityState === "visible",
		() => false,
	);
	const finePointer = useSyncExternalStore(
		subscribePointer,
		() => window.matchMedia(FINE_POINTER).matches,
		() => false,
	);
	const mounted = near && wide && finePointer && !reduced && phase !== "failed";
	const ready = mounted && phase === "ready";
	const playing = ready && onScreen && pageVisible && !hovering && !focused;

	// Starts loading a screen ahead, so the Reference is usually ready by the time the window is in view.
	useEffect(() => {
		const stage = stageRef.current;
		if (!stage) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) setNear(true);
			},
			{ rootMargin: "100% 0px" },
		);
		observer.observe(stage);
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		const stage = stageRef.current;
		if (!stage) return;
		const observer = new ResizeObserver(() => {
			const width = stage.clientWidth;
			stage.style.setProperty("--frame-scale", String(width / FRAME_WIDTH));
			setWide(width >= MIN_STAGE_WIDTH);
		});
		observer.observe(stage);
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		if (!mounted) {
			setPhase((current) => (current === "ready" ? "loading" : current));
			return;
		}
		let timer: number | undefined;
		const arm = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(() => setPhase("failed"), STALL_MS);
		};
		const onMessage = (event: MessageEvent) => {
			if (event.origin !== window.location.origin) return;
			if (event.source !== frameRef.current?.contentWindow) return;
			const { data } = event;
			if (typeof data !== "object" || data === null) return;
			if (!("source" in data) || data.source !== DEMO_SOURCE) return;
			if (!("state" in data)) return;
			if (data.state === "loading") return arm();
			window.clearTimeout(timer);
			if (data.state === "ready") setPhase("ready");
			else if (data.state === "error") setPhase("failed");
		};
		window.addEventListener("message", onMessage);
		arm();
		return () => {
			window.removeEventListener("message", onMessage);
			window.clearTimeout(timer);
		};
	}, [mounted]);

	useEffect(() => {
		const stage = stageRef.current;
		const frame = frameRef.current;
		const cursor = cursorRef.current;
		if (!playing || !stage || !frame || !cursor) return;
		const controller = new AbortController();
		void playReference({ stage, frame, cursor }, controller.signal);
		return () => controller.abort();
	}, [playing, run]);

	// Focus moving into the frame fires no focus event on it, only blur on this window, so focus is read
	// from the active element whenever this window gains or loses focus. Only focus that follows a real
	// press counts as the visitor's, since the Reference may move focus itself; presses inside the frame
	// happen in its own document.
	useEffect(() => {
		const stage = stageRef.current;
		const doc = ready ? frameRef.current?.contentDocument : null;
		if (!stage) return;
		const note = (event: Event) => {
			if (event.isTrusted) lastInput.current = performance.now();
		};
		let timer: number | undefined;
		const sync = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(() => {
				if (!stage.contains(document.activeElement)) hold("focus", false);
				else if (performance.now() - lastInput.current < VISITOR_FOCUS_MS)
					hold("focus", true);
			}, 0);
		};
		const types = ["keydown", "pointerdown", "mousedown"] as const;
		for (const type of types) document.addEventListener(type, note, true);
		for (const type of types) doc?.addEventListener(type, note, true);
		window.addEventListener("blur", sync);
		window.addEventListener("focus", sync);
		return () => {
			for (const type of types) document.removeEventListener(type, note, true);
			for (const type of types) doc?.removeEventListener(type, note, true);
			window.removeEventListener("blur", sync);
			window.removeEventListener("focus", sync);
			window.clearTimeout(timer);
		};
	}, [ready]);

	// Letting go replays the script from the start, so the cursor never resumes mid-step, and only once
	// both pointer and focus have left.
	function hold(source: "pointer" | "focus", on: boolean) {
		const current = held.current;
		if (current[source] === on) return;
		current[source] = on;
		(source === "pointer" ? setHovering : setFocused)(on);
		if (!on && !current.pointer && !current.focus) setRun((value) => value + 1);
	}

	function onPointerEnter(event: PointerEvent) {
		if (event.pointerType === "mouse") hold("pointer", true);
	}

	function onPointerLeave(event: PointerEvent) {
		if (event.pointerType === "mouse") hold("pointer", false);
	}

	return (
		<StudioWindow title="API Reference">
			<div
				ref={stageRef}
				onPointerEnter={onPointerEnter}
				onPointerLeave={onPointerLeave}
				className="relative aspect-[16/10] overflow-hidden bg-fd-muted"
			>
				<img
					src={SHOTS.reference.src}
					alt={ready ? "" : SHOTS.reference.alt}
					aria-hidden={ready || undefined}
					width={SHOTS.reference.width}
					height={SHOTS.reference.height}
					loading="lazy"
					decoding="async"
					className="absolute inset-0 size-full object-cover object-top-left"
				/>
				{mounted ? (
					<iframe
						ref={frameRef}
						src={DEMO_REFERENCE_URL}
						title="Senly API Reference"
						inert={!ready || undefined}
						style={{
							width: FRAME_WIDTH,
							height: FRAME_HEIGHT,
							transform: "scale(var(--frame-scale))",
						}}
						className={cn(
							"absolute top-0 left-0 origin-top-left border-0 bg-fd-background transition-opacity duration-500 ease-out",
							ready ? "opacity-100" : "opacity-0",
						)}
					/>
				) : null}
				<div
					ref={cursorRef}
					aria-hidden="true"
					data-visible={playing ? "" : undefined}
					className="pointer-events-none absolute top-0 left-0 z-10 opacity-0 transition-[transform,opacity] duration-[650ms,200ms] ease-[cubic-bezier(0.4,0,0.2,1),ease-out] data-visible:opacity-100 [&[data-press]_svg]:scale-85"
				>
					<svg
						viewBox="0 0 20 20"
						className="size-5 drop-shadow-[0_1px_1px_rgb(0_0_0/0.25)] transition-[scale] duration-140 ease-out"
					>
						<path
							d="M4 2.5v13.2l3.4-3.1 2.3 5.1 2.2-1-2.3-5h4.6z"
							fill="var(--color-fd-foreground)"
							stroke="var(--color-fd-background)"
							strokeWidth="1.2"
							strokeLinejoin="round"
						/>
					</svg>
				</div>
			</div>
		</StudioWindow>
	);
}
