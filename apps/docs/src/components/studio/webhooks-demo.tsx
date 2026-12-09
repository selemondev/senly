"use client";

import {
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
	type PointerEvent,
} from "react";
import { z } from "zod";

import { AutopilotCursor } from "@/components/landing/kit/autopilot-cursor";
import { cn } from "@/components/landing/kit/cn";
import { usePlayback } from "@/components/landing/kit/use-playback";

import { demoRoute, SHOTS } from "./shots";
import {
	playWebhooks,
	WEBHOOKS_FRAME_HEIGHT,
	WEBHOOKS_FRAME_WIDTH,
} from "./webhooks-autopilot";
import { StudioWindow } from "./window";

const DEMO_SOURCE = "senly-studio-demo";
const demoMessageSchema = z.object({
	source: z.literal(DEMO_SOURCE),
	state: z.string(),
});
const START_URL = demoRoute("/webhooks?view=deliveries");
const STALL_MS = 45_000;
const MIN_STAGE_WIDTH = 480;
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

export function WebhooksDemo() {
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
	const [cycle, setCycle] = useState(0);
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
			stage.style.setProperty(
				"--frame-scale",
				String(width / WEBHOOKS_FRAME_WIDTH),
			);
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
			const parsed = demoMessageSchema.safeParse(event.data);
			if (!parsed.success) return;
			const { state } = parsed.data;
			if (state === "loading") return arm();
			window.clearTimeout(timer);
			if (state === "ready") setPhase("ready");
			else if (state === "error") setPhase("failed");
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
		void playWebhooks({ stage, frame, cursor }, controller.signal);
		return () => controller.abort();
	}, [playing, cycle]);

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

	function hold(source: "pointer" | "focus", on: boolean) {
		const current = held.current;
		if (current[source] === on) return;
		current[source] = on;
		(source === "pointer" ? setHovering : setFocused)(on);
		if (!on && !current.pointer && !current.focus)
			setCycle((value) => value + 1);
	}

	function onPointerEnter(event: PointerEvent) {
		if (event.pointerType === "mouse") hold("pointer", true);
	}

	function onPointerLeave(event: PointerEvent) {
		if (event.pointerType === "mouse") hold("pointer", false);
	}

	return (
		<StudioWindow title="Webhooks">
			<div
				ref={stageRef}
				onPointerEnter={onPointerEnter}
				onPointerLeave={onPointerLeave}
				className="relative aspect-[16/10] overflow-hidden bg-fd-muted"
			>
				<img
					src={SHOTS.webhooks.src}
					alt={ready ? "" : SHOTS.webhooks.alt}
					aria-hidden={ready || undefined}
					width={SHOTS.webhooks.width}
					height={SHOTS.webhooks.height}
					loading="lazy"
					decoding="async"
					className="absolute inset-0 size-full object-cover object-top-left"
				/>
				{mounted ? (
					<iframe
						ref={frameRef}
						src={START_URL}
						title="Webhook deliveries demo"
						inert={!ready || undefined}
						style={{
							width: WEBHOOKS_FRAME_WIDTH,
							height: WEBHOOKS_FRAME_HEIGHT,
							transform: "scale(var(--frame-scale))",
						}}
						className={cn(
							"absolute top-0 left-0 origin-top-left border-0 bg-fd-background transition-opacity duration-300 ease-out motion-reduce:transition-none",
							ready ? "opacity-100" : "opacity-0",
						)}
					/>
				) : null}
				<div
					ref={cursorRef}
					aria-hidden="true"
					className="pointer-events-none absolute top-0 left-0 z-10 opacity-0 transition-opacity duration-150 ease-out data-visible:opacity-100 data-visible:duration-300"
				>
					<AutopilotCursor />
				</div>
			</div>
		</StudioWindow>
	);
}
