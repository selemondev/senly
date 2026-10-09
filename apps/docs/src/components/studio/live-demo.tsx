"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { cn } from "@/components/landing/kit/cn";

import { DEMO_APP_URL, demoRoute, SHOTS } from "./shots";
import { ArrowLink, StudioWindow } from "./window";

const DEMO_SOURCE = "senly-studio-demo";
const START_URL = demoRoute("/customers");
// The demo posts progress while it boots; this long without a message means it stalled.
const STALL_MS = 45_000;
const STALL_MESSAGE = "The demo stopped responding while it loaded.";
const FALLBACK_ERROR = "The demo reported an error while it loaded.";
// The hero shot's CSS viewport. From lg up the frame renders Studio at this size and scales it to fit,
// so its container queries match the shot and every column stays. Keep in step with the iframe classes.
const DESKTOP_WIDTH = 1440;

type DemoState =
	| { phase: "idle" }
	| { phase: "loading"; progress: number }
	| { phase: "ready" }
	| { phase: "error"; message: string };

type DemoMessage =
	| { state: "loading"; progress: number }
	| { state: "ready" }
	| { state: "error"; message: string };

function readMessage(data: unknown): DemoMessage | null {
	if (typeof data !== "object" || data === null) return null;
	const message = data as Record<string, unknown>;
	if (message.source !== DEMO_SOURCE) return null;
	switch (message.state) {
		case "loading": {
			const progress =
				typeof message.progress === "number" ? message.progress : 0;
			return { state: "loading", progress: Math.min(Math.max(progress, 0), 1) };
		}
		case "ready":
			return { state: "ready" };
		case "error":
			return {
				state: "error",
				message:
					typeof message.message === "string" && message.message !== ""
						? message.message
						: FALLBACK_ERROR,
			};
		default:
			return null;
	}
}

function announcement(state: DemoState): string {
	switch (state.phase) {
		case "idle":
			return "";
		case "loading":
			return "Loading the live Studio.";
		case "ready":
			return "The live Studio is ready.";
		case "error":
			return `The live Studio did not load. ${state.message}`;
	}
}

export function LiveDemo() {
	const [state, setState] = useState<DemoState>({ phase: "idle" });
	const stageRef = useRef<HTMLDivElement>(null);
	const frameRef = useRef<HTMLIFrameElement>(null);
	const progressRef = useRef<HTMLDivElement>(null);
	const fallbackRef = useRef<HTMLAnchorElement>(null);
	const cardHadFocus = useRef(false);
	const started = state.phase !== "idle";
	const loading = state.phase === "loading";
	const failed = state.phase === "error";
	const ready = state.phase === "ready";
	const framed = started && !failed;

	useEffect(() => {
		if (!started) return;
		let timer: number | undefined;
		const arm = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(() => {
				cardHadFocus.current = document.activeElement === progressRef.current;
				setState((current) =>
					current.phase === "loading"
						? { phase: "error", message: STALL_MESSAGE }
						: current,
				);
			}, STALL_MS);
		};
		const onMessage = (event: MessageEvent) => {
			if (event.origin !== window.location.origin) return;
			if (event.source !== frameRef.current?.contentWindow) return;
			const message = readMessage(event.data);
			if (message === null) return;
			if (message.state === "loading") arm();
			else {
				window.clearTimeout(timer);
				cardHadFocus.current = document.activeElement === progressRef.current;
			}
			setState((current) => {
				if (current.phase !== "loading") return current;
				switch (message.state) {
					case "loading":
						return {
							phase: "loading",
							progress: Math.max(current.progress, message.progress),
						};
					case "ready":
						return { phase: "ready" };
					case "error":
						return { phase: "error", message: message.message };
				}
			});
		};
		window.addEventListener("message", onMessage);
		arm();
		return () => {
			window.removeEventListener("message", onMessage);
			window.clearTimeout(timer);
		};
	}, [started]);

	// The Try button unmounts on click, so focus would otherwise fall back to <body>.
	useEffect(() => {
		if (loading) progressRef.current?.focus({ preventScroll: true });
	}, [loading]);

	// Only take focus that was on the progress card when it unmounted, never from elsewhere on the page.
	useEffect(() => {
		if ((!ready && !failed) || !cardHadFocus.current) return;
		const target = ready ? frameRef.current : fallbackRef.current;
		target?.focus({ preventScroll: true });
	}, [ready, failed]);

	// Layout effect so the first painted frame is already scaled.
	useLayoutEffect(() => {
		const stage = stageRef.current;
		const frame = frameRef.current;
		if (!framed || !stage || !frame) return;
		const observer = new ResizeObserver(([entry]) => {
			if (!entry) return;
			frame.style.setProperty(
				"--demo-scale",
				String(entry.contentRect.width / DESKTOP_WIDTH),
			);
		});
		observer.observe(stage);
		frame.style.setProperty(
			"--demo-scale",
			String(stage.clientWidth / DESKTOP_WIDTH),
		);
		return () => observer.disconnect();
	}, [framed]);

	const progress = state.phase === "loading" ? state.progress : 1;
	const percent = Math.round(progress * 100);

	return (
		<figure id="live-demo" className="flex scroll-mt-24 flex-col gap-4">
			<StudioWindow title="Senly Studio">
				{/* A 16:10 box leaves Studio about 220px tall on phones, too short to use once it runs. */}
				<div
					ref={stageRef}
					className={cn(
						"relative aspect-[16/10] overflow-hidden bg-fd-muted",
						started && "max-lg:aspect-auto max-lg:h-[min(70svh,40rem)]",
					)}
				>
					{/* Stays opaque under the frame as it fades in: fading both at once lets the background show
					    through mid-fade. */}
					<div inert={ready || undefined} className="absolute inset-0">
						<img
							src={SHOTS.hero.src}
							alt={SHOTS.hero.alt}
							width={SHOTS.hero.width}
							height={SHOTS.hero.height}
							fetchPriority="high"
							decoding="async"
							className="size-full object-cover object-top-left"
						/>

						{state.phase === "idle" ? (
							<div className="absolute inset-0 grid place-items-center bg-fd-foreground/5">
								<button
									type="button"
									onClick={() => setState({ phase: "loading", progress: 0 })}
									className="btn-ember inline-flex min-h-11 items-center gap-2.5 px-5 text-sm font-medium text-fd-foreground shadow-[0_1px_2px_rgb(0_0_0/0.12),0_12px_32px_-12px_rgb(0_0_0/0.35)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
								>
									<svg
										aria-hidden="true"
										viewBox="0 0 16 16"
										className="size-3.5"
										fill="currentColor"
									>
										<path d="M4.5 2.75v10.5L13 8z" />
									</svg>
									Try the live Studio
								</button>
							</div>
						) : null}

						{state.phase === "loading" ? (
							<div className="absolute inset-0 grid place-items-center bg-fd-background/70 px-6 backdrop-blur-[2px]">
								<div
									ref={progressRef}
									tabIndex={-1}
									className="flex w-full max-w-xs flex-col gap-3 rounded-xl border border-fd-border bg-fd-card p-4 shadow-[0_1px_2px_rgb(0_0_0/0.08),0_12px_32px_-16px_rgb(0_0_0/0.3)] focus:outline-none"
								>
									<div className="flex items-baseline justify-between gap-4 text-sm">
										<span className="font-medium text-fd-foreground">
											Starting Studio
										</span>
										<span className="font-mono text-xs text-fd-muted-foreground tabular-nums">
											{percent}%
										</span>
									</div>
									<div
										role="progressbar"
										aria-label="Loading the live Studio"
										aria-valuemin={0}
										aria-valuemax={100}
										aria-valuenow={percent}
										className="h-1 overflow-hidden rounded-full bg-fd-muted"
									>
										<div
											className="h-full origin-left rounded-full bg-brand transition-transform duration-300 ease-out motion-reduce:transition-none"
											style={{ transform: `scaleX(${progress})` }}
										/>
									</div>
									<p className="text-xs text-pretty text-fd-muted-foreground">
										Loading the sample customers, invoices and webhook
										deliveries.
									</p>
								</div>
							</div>
						) : null}

						{state.phase === "error" ? (
							<div className="absolute inset-0 grid place-items-center bg-fd-background/80 px-6 backdrop-blur-[2px]">
								<div className="flex w-full max-w-sm flex-col items-start gap-2 rounded-xl border border-fd-border bg-fd-card p-4 text-sm shadow-[0_1px_2px_rgb(0_0_0/0.08),0_12px_32px_-16px_rgb(0_0_0/0.3)]">
									<p className="font-medium text-fd-foreground">
										The live Studio did not load.
									</p>
									<p className="text-pretty break-words text-fd-muted-foreground">
										{state.message}
									</p>
									<a
										ref={fallbackRef}
										href={DEMO_APP_URL}
										className="-my-1 inline-flex min-h-11 items-center font-medium text-fd-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
									>
										Open Studio full screen
									</a>
								</div>
							</div>
						) : null}
					</div>

					{framed ? (
						<iframe
							ref={frameRef}
							inert={!ready}
							title="Senly Studio live demo"
							src={START_URL}
							allow="clipboard-write"
							className={cn(
								"absolute inset-0 size-full border-0 bg-fd-card transition-opacity duration-300 ease-out motion-reduce:transition-none lg:right-auto lg:bottom-auto lg:h-[900px] lg:w-[1440px] lg:origin-top-left lg:scale-(--demo-scale)",
								ready ? "opacity-100" : "pointer-events-none opacity-0",
							)}
						/>
					) : null}
				</div>
			</StudioWindow>

			<p role="status" className="sr-only">
				{announcement(state)}
			</p>

			<figcaption className="flex flex-col items-center gap-x-6 gap-y-1 text-center text-sm text-fd-muted-foreground sm:flex-row sm:justify-between sm:text-left">
				<span className="text-pretty">
					Live demo on sample data. Edits last until every demo tab is closed,
					and no webhook is sent.
				</span>
				<ArrowLink href={DEMO_APP_URL} className="shrink-0">
					Open full screen
				</ArrowLink>
			</figcaption>
		</figure>
	);
}
