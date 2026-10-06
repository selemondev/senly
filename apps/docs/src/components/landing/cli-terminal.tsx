"use client";

import {
	Fragment,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ReactNode,
} from "react";

import {
	CHAR_MS,
	isPrompt,
	promptFrame,
	SPIN_FRAME_MS,
	TRANSCRIPT_IDS,
	TRANSCRIPTS,
	type Prompt,
	type PromptFrame,
	type Tone,
	type TranscriptId,
} from "./cli-transcripts";
import { FrameDots } from "./kit/frame";
import type { CommandToken, TerminalColors } from "./kit/highlight";
import { Showcase, type ShowcaseItem } from "./kit/showcase";
import { useSwap } from "./kit/use-swap";

const SPIN_FRAMES = ["◒", "◐", "◓", "◑"];
/** Redraws at most this often; fine enough for typing and the spinner. */
const TICK_MS = 16;

export type Commands = Record<TranscriptId, readonly CommandToken[]>;

function Cursor() {
	return (
		<span
			aria-hidden="true"
			className="inline-block h-[1.1em] w-[0.6em] translate-y-[0.2em] bg-white/70"
		/>
	);
}

/** The first `chars` characters of the command, keeping each token's colour. */
function Typed({
	tokens,
	chars,
}: {
	tokens: readonly CommandToken[];
	chars: number;
}) {
	let left = chars;
	return tokens.map((token, at) => {
		if (left <= 0) return null;
		const text = token.content.slice(0, left);
		left -= text.length;
		return (
			<span key={at} style={{ color: token.dark }}>
				{text}
			</span>
		);
	});
}

/** A clack prompt: open, its options with the cursor and checks; answered, the message and the pick. */
function PromptRows({
	prompt,
	frame,
	colors,
	row,
}: {
	prompt: Prompt;
	/** Undefined once the prompt is answered. */
	frame: PromptFrame | undefined;
	colors: TerminalColors;
	row: string;
}) {
	const tone = (name: Tone) => ({ color: colors[name] });
	// Keyed so the message row stays put as the list collapses and only the answer rises in.
	const rows = [
		<div key="message" data-phase="in" className={row}>
			<span style={tone("green")}>{frame ? "◆" : "◇"}</span>
			{`  ${prompt.message}`}
		</div>,
	];
	if (!frame) {
		rows.push(
			<div key="answer" data-phase="in" className={row} style={tone("dim")}>
				{`│  ${prompt.picks.map((pick) => prompt.options[pick]).join(", ")}`}
			</div>,
		);
		return rows;
	}
	const { cursor, checked: checks } = frame;
	const option = (label: string, at: number) => {
		const active = cursor === at;
		const checked = checks.includes(at);
		const color = colors[active || checked ? "green" : "dim"];
		// Clack's ◻/◼ only exist in colour emoji fonts, which ignore the colour, so the box is drawn in CSS
		// inside one monospace cell to keep the columns.
		const marker =
			prompt.kind === "multiselect" ? (
				<>
					<span aria-hidden="true" className="inline-block w-[1ch] text-center">
						<span
							className="inline-block size-[0.62em] border align-middle"
							style={{
								borderColor: color,
								backgroundColor: checked ? color : undefined,
							}}
						/>
					</span>
					<span className="sr-only">{checked ? "checked" : "not checked"}</span>
				</>
			) : (
				<span style={{ color }}>{active ? "●" : "○"}</span>
			);
		return (
			<>
				{marker}
				<span style={active ? undefined : tone("dim")}>{` ${label}`}</span>
			</>
		);
	};
	const bar = <span style={tone("green")}>│</span>;
	if (prompt.kind === "confirm") {
		rows.push(
			<div key="options" data-phase="in" className={row}>
				{bar}
				{"  "}
				{prompt.options.map((label, at) => (
					<Fragment key={label}>
						{at > 0 ? <span style={tone("dim")}> / </span> : null}
						{option(label, at)}
					</Fragment>
				))}
			</div>,
		);
	} else {
		prompt.options.forEach((label, at) => {
			rows.push(
				<div key={`option-${at}`} data-phase="in" className={row}>
					{bar}
					{"  "}
					{option(label, at)}
				</div>,
			);
		});
	}
	rows.push(
		<div key="end" data-phase="in" className={row} style={tone("green")}>
			└
		</div>,
	);
	return rows;
}

/** A run as it stands `now` ms in. `live` rows rise in as they print. */
function Run({
	id,
	tokens,
	colors,
	now,
	live = false,
}: {
	id: TranscriptId;
	tokens: readonly CommandToken[];
	colors: TerminalColors;
	now: number;
	live?: boolean;
}) {
	const { entries, running, start, shows, settles, done } = TRANSCRIPTS[id];
	const typing = now < shows[0]!;
	const row = live ? "code-swap whitespace-pre" : "whitespace-pre";
	const tone = (name: Tone) => ({ color: colors[name] });
	return (
		<>
			<div className="whitespace-pre">
				<span style={tone("dim")}>$ </span>
				<Typed
					tokens={tokens}
					chars={Math.max(0, Math.floor((now - start) / CHAR_MS))}
				/>
				{typing ? <Cursor /> : null}
			</div>
			{entries.map((line, at) => {
				if (now < shows[at]!) return null;
				if (isPrompt(line)) {
					return (
						<PromptRows
							key={at}
							prompt={line}
							frame={promptFrame(line, now - shows[at]!)}
							colors={colors}
							row={row}
						/>
					);
				}
				const spinning = line.spin !== undefined && now < settles[at]!;
				return (
					<div key={at} data-phase="in" className={row}>
						{spinning ? (
							<>
								<span style={{ color: colors.magenta }}>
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
								<span style={tone(line.mark[0])}>{line.mark[1]}</span>
								{line.text}
								{line.tail ? (
									<span style={tone(line.tail[0])}>{line.tail[1]}</span>
								) : null}
							</>
						)}
					</div>
				);
			})}
			{running || now < done ? null : (
				<div data-phase="in" className={row}>
					<span style={tone("dim")}>$ </span>
					<Cursor />
				</div>
			)}
		</>
	);
}

/**
 * Replays a CLI run: the command types in, then the output prints line by line and holds. The window
 * stays put when `id` changes; only the lines swap. `playing` pauses and resumes the run.
 */
function CliTerminal({
	id,
	playing,
	commands,
	colors,
}: {
	id: TranscriptId;
	playing: boolean;
	commands: Commands;
	colors: TerminalColors;
}) {
	const panelRef = useRef<HTMLDivElement>(null);
	const clock = useRef(0);
	const [ms, setMs] = useState(0);
	const [leavingMs, setLeavingMs] = useState(0);
	const { shown, leaving, phase, reduced } = useSwap(id, (a, b) => a === b, {
		mustHide: () => (panelRef.current?.scrollLeft ?? 0) > 0,
		// The clock restarts in the same render as the swap, so the new run never shows the old run's time.
		onSwap: () => {
			setLeavingMs(ms);
			setMs(0);
			clock.current = 0;
			if (panelRef.current) panelRef.current.scrollLeft = 0;
		},
	});
	const now = reduced ? Infinity : ms;
	const end = TRANSCRIPTS[shown].done;
	// Every run, finished and invisible, shares the cell so the window keeps the largest size; a run whose
	// open prompt list stands taller than its finished output also holds that moment. Built once, not on
	// every tick of the replay clock.
	const sizers = useMemo(
		() =>
			TRANSCRIPT_IDS.flatMap((other) => {
				const { peak } = TRANSCRIPTS[other];
				return (peak === undefined ? [Infinity] : [Infinity, peak]).map(
					(moment) => (
						<div
							key={`${other}-${moment}`}
							aria-hidden="true"
							inert
							className="invisible [grid-area:1/1] px-5"
						>
							<Run
								id={other}
								tokens={commands[other]}
								colors={colors}
								now={moment}
							/>
						</div>
					),
				);
			}),
		[commands, colors],
	);

	useEffect(() => {
		if (!playing || reduced) return;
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
	}, [playing, reduced, shown, end]);

	return (
		<div
			role="region"
			aria-label="Terminal"
			// The code windows' surface, so the terminal sits beside them; the text takes the theme's terminal colours.
			className="w-full overflow-hidden rounded-2xl border border-white/10 bg-[#16161a] shadow-[0_24px_64px_-32px_rgb(0_0_0/0.6)]"
			style={{ color: colors.foreground }}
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
							<Run
								id={leaving}
								tokens={commands[leaving]}
								colors={colors}
								now={leavingMs}
							/>
						</div>
					) : null}
					<div
						data-phase={phase === "out" ? "out" : undefined}
						className="code-swap [grid-area:1/1] px-5"
					>
						<Run
							key={shown}
							id={shown}
							tokens={commands[shown]}
							colors={colors}
							now={now}
							live
						/>
					</div>
					{sizers}
				</div>
			</div>
		</div>
	);
}

/** The CLI rows beside one terminal that replays the open row's run. */
export function CliShowcase({
	header,
	views,
	commands,
	colors,
}: {
	header: ReactNode;
	views: readonly (ShowcaseItem & { id: TranscriptId })[];
	commands: Commands;
	colors: TerminalColors;
}) {
	return (
		<Showcase
			header={header}
			views={views}
			// Pinned to the top, not centred, so the window stays still while the rows open and close.
			stageClassName="lg:mt-52 lg:self-start"
			stage={(index, playing) => (
				<CliTerminal
					id={views[index]?.id ?? "init"}
					playing={playing}
					commands={commands}
					colors={colors}
				/>
			)}
		/>
	);
}
