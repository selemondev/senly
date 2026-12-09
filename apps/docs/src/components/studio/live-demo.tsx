"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import { cn } from "@/components/landing/kit/cn";

import { DEMO_APP_URL, demoRoute, SHOTS } from "./shots";
import { ArrowLink, StudioWindow } from "./window";

const DEMO_SOURCE = "senly-studio-demo";
const START_URL = demoRoute("/customers");
const STALL_MS = 45_000;
const STALL_MESSAGE = "The demo stopped responding.";
const FALLBACK_ERROR = "The demo returned an error.";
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

const demoMessageSchema = z.discriminatedUnion("state", [
	z.object({
		source: z.literal(DEMO_SOURCE),
		state: z.literal("loading"),
		progress: z.number().catch(0),
	}),
	z.object({
		source: z.literal(DEMO_SOURCE),
		state: z.literal("ready"),
	}),
	z.object({
		source: z.literal(DEMO_SOURCE),
		state: z.literal("error"),
		message: z.string().min(1).catch(FALLBACK_ERROR),
	}),
]);

function readMessage(data: unknown): DemoMessage | null {
	const parsed = demoMessageSchema.safeParse(data);
	if (!parsed.success) return null;
	const message = parsed.data;
	switch (message.state) {
		case "loading":
			return {
				state: "loading",
				progress: Math.min(Math.max(message.progress, 0), 1),
			};
		case "ready":
			return { state: "ready" };
		case "error":
			return { state: "error", message: message.message };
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

	useEffect(() => {
		if (loading) progressRef.current?.focus({ preventScroll: true });
	}, [loading]);

	useEffect(() => {
		if ((!ready && !failed) || !cardHadFocus.current) return;
		const target = ready ? frameRef.current : fallbackRef.current;
		target?.focus({ preventScroll: true });
	}, [ready, failed]);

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
			<StudioWindow title="Studio">
				{/* A 16:10 box leaves Studio about 220px tall on phones, too short to use once it runs. */}
				<div
					ref={stageRef}
					className={cn(
						"relative aspect-[16/10] max-h-[calc(100vh-120px)] overflow-hidden bg-fd-muted",
						started && "max-lg:aspect-auto max-lg:h-[min(70svh,40rem)]",
					)}
				>
					{/* Fading both at once would let the background show through mid-fade. */}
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
							<div className="absolute inset-0 grid place-items-center bg-fd-background/55 px-6 backdrop-blur-md">
								<div
									role="progressbar"
									aria-label="Starting Studio"
									aria-valuemin={0}
									aria-valuemax={100}
									aria-valuenow={percent}
									className="absolute inset-x-0 top-0 h-0.5 overflow-hidden bg-fd-border/60"
								>
									<div
										className="h-full origin-left bg-brand transition-transform duration-500 ease-out motion-reduce:transition-none"
										style={{ transform: `scaleX(${progress})` }}
									/>
								</div>
								<div
									ref={progressRef}
									tabIndex={-1}
									className="flex items-center gap-3 rounded-full bg-fd-card py-2 pr-4 pl-2 shadow-[0_0_0_1px_rgb(19_19_22/0.06),0_1px_1px_-0.5px_rgb(19_19_22/0.06),0_3px_3px_-1.5px_rgb(19_19_22/0.06),0_6px_6px_-3px_rgb(19_19_22/0.06),0_12px_12px_-6px_rgb(19_19_22/0.06),0_24px_24px_-12px_rgb(19_19_22/0.06)] focus:outline-none"
								>
									<svg
										aria-hidden="true"
										viewBox="0 0 24 24"
										className="size-7 -rotate-90"
									>
										<circle
											cx="12"
											cy="12"
											r="9"
											fill="none"
											stroke="currentColor"
											strokeOpacity="0.12"
											strokeWidth="2.5"
										/>
										<circle
											cx="12"
											cy="12"
											r="9"
											fill="none"
											stroke="var(--color-brand)"
											strokeWidth="2.5"
											strokeLinecap="round"
											pathLength={1}
											strokeDasharray="1"
											strokeDashoffset={1 - progress}
											className="transition-[stroke-dashoffset] duration-500 ease-out motion-reduce:transition-none"
										/>
									</svg>
									<span className="text-sm font-medium text-fd-foreground">
										Starting Studio
									</span>
									<span className="font-mono text-xs text-fd-muted-foreground tabular-nums">
										{percent}%
									</span>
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
							title="Studio live demo"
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
				<span className="text-pretty">Live demo on sample data</span>
				<ArrowLink href={DEMO_APP_URL} className="shrink-0">
					Open full screen
				</ArrowLink>
			</figcaption>
		</figure>
	);
}
