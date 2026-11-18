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

const TICK_MS = 16;

const contentClass =
	"grid w-max min-w-full grid-cols-[minmax(0,1fr)] content-start px-5 py-4 font-mono text-[0.8125rem] leading-normal [&>.whitespace-pre]:w-max [&>.whitespace-pre]:pr-5 [&_.whitespace-pre-wrap]:whitespace-pre [&_.whitespace-pre-wrap]:[overflow-wrap:normal]";

export interface SessionRun {
	transcript: Transcript;
	tokens: readonly CommandToken[];
}

const subscribeVisibility = (listener: () => void) => {
	document.addEventListener("visibilitychange", listener);
	return () => document.removeEventListener("visibilitychange", listener);
};

export function SessionTerminal({
	runs,
	colors,
	label,
	title,
	skipFirst = false,
}: {
	runs: readonly SessionRun[];
	colors: TerminalColors;
	label: string;
	title: string;
	skipFirst?: boolean;
}) {
	const rootRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const initial = skipFirst ? (runs[0]?.transcript.done ?? 0) : 0;
	const clock = useRef(initial);
	const following = useRef(true);
	const [ms, setMs] = useState(initial);
	const [hovering, setHovering] = useState(false);
	const [focused, setFocused] = useState(false);
	const { active, reduced } = usePlayback(rootRef);
	const pageVisible = useSyncExternalStore(
		subscribeVisibility,
		() => document.visibilityState === "visible",
		() => false,
	);
	const playing = active && pageVisible && !hovering && !focused && !reduced;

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

	useLayoutEffect(() => {
		const panel = panelRef.current;
		const content = contentRef.current;
		if (!panel || !content || reduced) return;
		content.style.minHeight = `${content.offsetHeight}px`;
		if (following.current) panel.scrollTop = panel.scrollHeight;
	}, [now, reduced]);

	function onScroll() {
		const panel = panelRef.current;
		const content = contentRef.current;
		if (!panel || !content) return;
		const line = Number.parseFloat(getComputedStyle(content).lineHeight) || 20;
		following.current =
			panel.scrollHeight - panel.clientHeight - panel.scrollTop <= line;
	}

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
			className="w-full overflow-hidden rounded-2xl border border-white/10 bg-[#16161a] shadow-[0_24px_64px_-32px_rgb(0_0_0/0.25)]"
			style={{ color: colors.foreground }}
		>
			<div className="flex min-h-11 items-center gap-3 border-b border-white/10 pl-4 text-white/60">
				<FrameDots />
				<span className="truncate font-mono text-xs">{title}</span>
			</div>
			<div className="relative">
				<div
					aria-hidden="true"
					inert
					className="scrollbar-subtle invisible h-[min(70vh,30rem)] overflow-x-auto overflow-y-hidden [scrollbar-gutter:stable]"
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
