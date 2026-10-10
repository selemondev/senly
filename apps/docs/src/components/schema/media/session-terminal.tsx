"use client";

import {
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";

import { Run } from "@/components/landing/cli-terminal";
import type { Transcript } from "@/components/landing/cli-transcripts";
import { FrameDots } from "@/components/landing/kit/frame";
import type {
	CommandToken,
	TerminalColors,
} from "@/components/landing/kit/highlight";
import { usePlayback } from "@/components/landing/kit/use-playback";

/** Redraws at most this often, like the landing terminal. */
const TICK_MS = 16;

// Output wraps at the window's width while note boxes, which never wrap, keep their full width (with
// the window's end padding) and scroll sideways. The sizer shares the class so both wrap alike.
const contentClass =
	"grid grid-cols-[minmax(0,1fr)] content-start px-5 py-4 font-mono text-[0.8125rem] leading-normal [&>.whitespace-pre]:w-max [&>.whitespace-pre]:pr-5";

export interface SessionRun {
	transcript: Transcript;
	tokens: readonly CommandToken[];
}

const subscribeVisibility = (listener: () => void) => {
	document.addEventListener("visibilitychange", listener);
	return () => document.removeEventListener("visibilitychange", listener);
};

/**
 * Replays CLI runs one after another in one terminal, each command typing in at the previous run's
 * prompt. Plays once while the section is on screen; hover, focus and a hidden tab pause it. The
 * window keeps the finished session's height, capped, and follows the newest line as it prints
 * until the visitor scrolls back; reaching the bottom again picks it up.
 */
export function SessionTerminal({
	runs,
	colors,
	label,
}: {
	runs: readonly SessionRun[];
	colors: TerminalColors;
	label: string;
}) {
	const rootRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const clock = useRef(0);
	const following = useRef(true);
	const [ms, setMs] = useState(0);
	const [hovering, setHovering] = useState(false);
	const [focused, setFocused] = useState(false);
	const { active, reduced } = usePlayback(rootRef);
	const pageVisible = useSyncExternalStore(
		subscribeVisibility,
		() => document.visibilityState === "visible",
		() => false,
	);
	const playing = active && pageVisible && !hovering && !focused && !reduced;

	// Each run starts at the moment the previous one hands back its prompt.
	const starts = useMemo(() => {
		let at = 0;
		return runs.map(({ transcript }) => {
			const start = at;
			at += transcript.done;
			return start;
		});
	}, [runs]);
	const end = (starts.at(-1) ?? 0) + (runs.at(-1)?.transcript.end ?? 0);
	const now = reduced ? Number.POSITIVE_INFINITY : ms;

	useEffect(() => {
		if (!playing) return;
		let frame = 0;
		let last: number | undefined;
		const tick = (stamp: number) => {
			clock.current += last === undefined ? 0 : Math.max(0, stamp - last);
			last = stamp;
			const next = Math.min(end, Math.floor(clock.current / TICK_MS) * TICK_MS);
			setMs(next);
			if (next < end) frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [playing, end]);

	// A collapsing prompt leaves blank rows that later output fills, so the content keeps its tallest height.
	useLayoutEffect(() => {
		const panel = panelRef.current;
		const content = contentRef.current;
		if (!panel || !content || reduced) return;
		content.style.minHeight = `${content.offsetHeight}px`;
		if (following.current) panel.scrollTop = panel.scrollHeight;
	}, [now, reduced]);

	// A visitor who scrolls back more than a line keeps their place; returning to the bottom follows again.
	function onScroll() {
		const panel = panelRef.current;
		const content = contentRef.current;
		if (!panel || !content) return;
		const line = Number.parseFloat(getComputedStyle(content).lineHeight) || 20;
		following.current =
			panel.scrollHeight - panel.clientHeight - panel.scrollTop <= line;
	}

	// Lines rewrap when the width changes, so the held height no longer fits.
	useLayoutEffect(() => {
		const panel = panelRef.current;
		const content = contentRef.current;
		if (!panel || !content) return;
		const observer = new ResizeObserver(() => {
			content.style.minHeight = "";
		});
		observer.observe(panel);
		return () => observer.disconnect();
	}, []);

	const session = (at: number, live: boolean) =>
		runs.map((run, index) =>
			at < starts[index]! ? null : (
				<Run
					key={index}
					transcript={run.transcript}
					tokens={run.tokens}
					colors={colors}
					now={at - starts[index]!}
					columns={Number.POSITIVE_INFINITY}
					live={live}
					last={index === runs.length - 1}
				/>
			),
		);

	return (
		<div
			ref={rootRef}
			role="region"
			aria-label={label}
			onPointerEnter={() => setHovering(true)}
			onPointerLeave={() => setHovering(false)}
			onFocus={() => setFocused(true)}
			onBlur={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget))
					setFocused(false);
			}}
			// The code windows' surface; the text takes the theme's terminal colours.
			className="w-full overflow-hidden rounded-2xl border border-white/10 bg-[#16161a] shadow-[0_24px_64px_-32px_rgb(0_0_0/0.6)]"
			style={{ color: colors.foreground }}
		>
			<div className="flex min-h-11 items-center gap-3 border-b border-white/10 pl-4 text-white/60">
				<FrameDots />
				<span className="truncate font-mono text-xs">
					{runs[0]?.transcript.cwd}
				</span>
			</div>
			<div className="relative">
				{/* The finished session sizes the window, up to the cap; a longer one scrolls. */}
				<div
					aria-hidden="true"
					inert
					className="scrollbar-subtle invisible max-h-[min(70vh,30rem)] overflow-x-auto overflow-y-hidden [scrollbar-gutter:stable]"
				>
					<div className={contentClass}>
						{session(Number.POSITIVE_INFINITY, false)}
					</div>
				</div>
				<div
					ref={panelRef}
					tabIndex={0}
					aria-label={runs.map((run) => run.transcript.command).join(", then ")}
					onScroll={onScroll}
					className="scrollbar-subtle absolute inset-0 overflow-auto [scrollbar-gutter:stable] outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset"
				>
					<div ref={contentRef} className={contentClass}>
						{session(now, true)}
					</div>
				</div>
			</div>
		</div>
	);
}
