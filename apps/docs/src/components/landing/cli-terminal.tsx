"use client";

import { useEffect, useRef, useState } from "react";

import {
	CHAR_MS,
	SPIN_FRAME_MS,
	TRANSCRIPT_IDS,
	TRANSCRIPTS,
	type Tone,
	type TranscriptId,
} from "./cli-transcripts";
import { FrameDots } from "./kit/frame";
import { useSwap } from "./kit/use-swap";

const SPIN_FRAMES = ["◒", "◐", "◓", "◑"];
/** Redraws at most this often; fine enough for typing and the spinner. */
const TICK_MS = 16;

// The terminal is dark in both page themes, so it reads the dark status tokens via data-senly-theme.
const TONES: Record<Tone, string> = {
	dim: "text-white/50",
	green: "text-(--senly-color-success-subtle-foreground)",
	yellow: "text-(--senly-color-warning-subtle-foreground)",
	brand: "text-brand",
};

function Cursor() {
	return (
		<span
			aria-hidden="true"
			className="inline-block h-[1.1em] w-[0.6em] translate-y-[0.2em] bg-white/70"
		/>
	);
}

/** A run as it stands `now` ms in. `live` rows rise in as they print. */
function Run({
	id,
	now,
	live = false,
}: {
	id: TranscriptId;
	now: number;
	live?: boolean;
}) {
	const { command, lines, running, start, shows, settles, done } =
		TRANSCRIPTS[id];
	const typing = now < shows[0]!;
	const row = live ? "code-swap whitespace-pre" : "whitespace-pre";
	return (
		<>
			<div className="whitespace-pre">
				<span className="text-white/50">$ </span>
				{command.slice(0, Math.max(0, Math.floor((now - start) / CHAR_MS)))}
				{typing ? <Cursor /> : null}
			</div>
			{lines.map((line, at) => {
				if (now < shows[at]!) return null;
				const spinning = line.spin !== undefined && now < settles[at]!;
				return (
					<div key={at} data-phase="in" className={row}>
						{spinning ? (
							<>
								<span className={TONES.brand}>
									{
										SPIN_FRAMES[
											Math.floor((now - shows[at]!) / SPIN_FRAME_MS) %
												SPIN_FRAMES.length
										]
									}
								</span>
								{`  ${line.spin}`}
							</>
						) : (
							<>
								<span className={TONES[line.mark[0]]}>{line.mark[1]}</span>
								{line.text}
								{line.tail ? (
									<span className={TONES[line.tail[0]]}>{line.tail[1]}</span>
								) : null}
							</>
						)}
					</div>
				);
			})}
			{running || now < done ? null : (
				<div data-phase="in" className={row}>
					<span className="text-white/50">$ </span>
					<Cursor />
				</div>
			)}
		</>
	);
}

// Every run, finished and invisible, shares the grid cell so the window keeps the largest size.
const SIZERS = TRANSCRIPT_IDS.map((id) => (
	<div
		key={id}
		aria-hidden="true"
		inert
		className="invisible [grid-area:1/1] px-5"
	>
		<Run id={id} now={Infinity} />
	</div>
));

/**
 * Replays a CLI run: the command types in, then the output prints line by line and holds. The window
 * stays put when `id` changes; only the lines swap. `playing` pauses and resumes the run.
 */
export function CliTerminal({
	id,
	playing,
}: {
	id: TranscriptId;
	playing: boolean;
}) {
	const panelRef = useRef<HTMLDivElement>(null);
	const clock = useRef(0);
	const [time, setTime] = useState({ id, ms: 0 });
	const [leavingMs, setLeavingMs] = useState(0);
	const { shown, leaving, phase, reduced } = useSwap(id, (a, b) => a === b, {
		mustHide: () => (panelRef.current?.scrollLeft ?? 0) > 0,
		onSwap: () => {
			setLeavingMs(time.id === shown ? time.ms : 0);
			if (panelRef.current) panelRef.current.scrollLeft = 0;
		},
	});
	const now = reduced ? Infinity : time.id === shown ? time.ms : 0;
	const end = TRANSCRIPTS[shown].done;

	useEffect(() => {
		clock.current = 0;
	}, [shown]);

	useEffect(() => {
		if (!playing || reduced) return;
		let frame = 0;
		let last: number | undefined;
		const tick = (stamp: number) => {
			clock.current += last === undefined ? 0 : Math.max(0, stamp - last);
			last = stamp;
			const ms = Math.min(end, Math.floor(clock.current / TICK_MS) * TICK_MS);
			setTime((prev) =>
				prev.id === shown && prev.ms === ms ? prev : { id: shown, ms },
			);
			if (ms < end) frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [playing, reduced, shown, end]);

	return (
		<div
			role="region"
			aria-label="Terminal"
			data-senly-theme="dark"
			className="w-full overflow-hidden rounded-2xl border border-white/10 bg-[#16161a] text-[#e1e4e8] shadow-[0_24px_64px_-32px_rgb(0_0_0/0.6)]"
		>
			<div className="flex min-h-11 items-center gap-3 border-b border-white/10 pl-4 text-white/60">
				<FrameDots />
				<span className="truncate font-mono text-xs">~/hono-app</span>
			</div>
			<div
				ref={panelRef}
				tabIndex={0}
				aria-label={TRANSCRIPTS[shown].command}
				className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset"
			>
				<div className="grid min-w-max py-4 font-mono text-[0.8125rem] leading-normal">
					{leaving ? (
						<div
							aria-hidden="true"
							inert
							className="code-leaving [grid-area:1/1] px-5"
						>
							<Run id={leaving} now={leavingMs} />
						</div>
					) : null}
					<div
						data-phase={phase === "out" ? "out" : undefined}
						className="code-swap [grid-area:1/1] px-5"
					>
						<Run key={shown} id={shown} now={now} live />
					</div>
					{SIZERS}
				</div>
			</div>
		</div>
	);
}
