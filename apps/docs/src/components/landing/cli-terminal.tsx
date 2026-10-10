"use client";

import {
	Fragment,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type ReactNode,
} from "react";

import {
	CHAR_MS,
	isNote,
	isPrompt,
	noteLayout,
	optionWindow,
	promptFrame,
	promptTyped,
	SPIN_FRAME_MS,
	TRANSCRIPT_IDS,
	TRANSCRIPTS,
	type ListPrompt,
	type NoteRow,
	type Prompt,
	type PromptFrame,
	type Tone,
	type Transcript,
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
			className="inline-block h-[1.1em] w-[0.6em] translate-y-[0.2em] bg-white/70 indent-0"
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

/** A list prompt's open rows: its options, windowed like clack's `maxItems`, with the cursor and checks. */
function listRows(
	prompt: ListPrompt,
	{ cursor, checked: checks }: PromptFrame,
	colors: TerminalColors,
	row: string,
): ReactNode[] {
	const tone = (name: Tone) => ({ color: colors[name] });
	const option = (label: string, at: number) => {
		const active = cursor === at;
		const checked = checks.includes(at);
		const color = colors[active || checked ? "green" : "dim"];
		// Clack's ◻/◼ only exist in colour emoji fonts, which ignore the colour, so the box is drawn in CSS
		// inside one monospace cell to keep the columns.
		const marker =
			prompt.kind === "multiselect" ? (
				<>
					<span
						aria-hidden="true"
						className="inline-block w-[1ch] indent-0 text-center"
					>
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
		return [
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
		];
	}
	const { from, to, above, below } = optionWindow(
		prompt.options.length,
		cursor,
		prompt.maxItems,
	);
	// null is a `...` row standing in for the options scrolled out of the window.
	const shown = [
		...(above ? [null] : []),
		...Array.from({ length: to - from }, (_, at) => from + at),
		...(below ? [null] : []),
	];
	// Keyed by row, not option, so the window redraws in place as it scrolls, like clack's.
	return shown.map((at, slot) => (
		<div key={`row-${slot}`} data-phase="in" className={row}>
			{bar}
			{"  "}
			{at === null ? (
				<span style={tone("dim")}>...</span>
			) : (
				option(prompt.options[at]!, at)
			)}
		</div>
	));
}

/** A clack prompt `elapsed` ms after it opens: open, its options or typed value; answered, the message and the answer. */
function PromptRows({
	prompt,
	elapsed,
	colors,
	row,
}: {
	prompt: Prompt;
	elapsed: number;
	colors: TerminalColors;
	row: string;
}) {
	const tone = (name: Tone) => ({ color: colors[name] });
	let body: ReactNode[] | undefined;
	if (prompt.kind === "text") {
		const typed = promptTyped(prompt, elapsed);
		if (typed !== undefined) {
			body = [
				<div key="input" data-phase="in" className={row}>
					<span style={tone("green")}>│</span>
					{"  "}
					{typed === 0 ? (
						// Clack shows the placeholder dim, its first character inverted as the cursor.
						<>
							<span className="bg-white/70 text-[#16161a]">
								{prompt.placeholder[0]}
							</span>
							<span style={tone("dim")}>{prompt.placeholder.slice(1)}</span>
						</>
					) : (
						<>
							{prompt.value.slice(0, typed)}
							<Cursor />
						</>
					)}
				</div>,
			];
		}
	} else {
		const frame = promptFrame(prompt, elapsed);
		if (frame) body = listRows(prompt, frame, colors, row);
	}
	// Keyed so the message row stays put as the prompt collapses and only the answer rises in.
	const message = (
		<div key="message" data-phase="in" className={row}>
			<span style={tone("green")}>{body ? "◆" : "◇"}</span>
			{`  ${prompt.message}`}
		</div>
	);
	if (!body) {
		const answer =
			prompt.kind === "text"
				? prompt.value
				: prompt.picks.map((pick) => prompt.options[pick]).join(", ");
		return [
			message,
			<div key="answer" data-phase="in" className={row} style={tone("dim")}>
				{`│  ${answer}`}
			</div>,
		];
	}
	return [
		message,
		...body,
		<div key="end" data-phase="in" className={row} style={tone("green")}>
			└
		</div>,
	];
}

/** One row of a clack note box, laid out to the terminal's width; box rows never wrap. */
function NoteRows({
	row: { note, part },
	columns,
	colors,
	className,
}: {
	row: NoteRow;
	columns: number;
	colors: TerminalColors;
	className: string;
}) {
	const tone = (name: Tone) => ({ color: colors[name] });
	const { inner, body } = noteLayout(note, columns);
	if (part === "top") {
		return (
			<div data-phase="in" className={className}>
				<span style={tone("green")}>◇</span>
				{`  ${note.title} `}
				<span style={tone("dim")}>
					{`${"─".repeat(Math.max(inner - note.title.length - 1, 1))}╮`}
				</span>
			</div>
		);
	}
	if (part === "bottom") {
		return (
			<div data-phase="in" className={className} style={tone("dim")}>
				{`├${"─".repeat(inner + 2)}╯`}
			</div>
		);
	}
	const edge = <span style={tone("dim")}>│</span>;
	return (part === "pad" ? [""] : body[part]!).map((text, at) => (
		<div key={at} data-phase="in" className={className}>
			{edge}
			{`  ${text.padEnd(inner)}`}
			{edge}
		</div>
	));
}

/**
 * A run as it stands `now` ms in, its note boxes fitted to `columns`. `live` rows rise in as they print.
 * `last` is false for a run another follows: its fresh prompt is where the next command types in.
 */
export function Run({
	transcript,
	tokens,
	colors,
	now,
	columns,
	live = false,
	last = true,
}: {
	transcript: Transcript;
	tokens: readonly CommandToken[];
	colors: TerminalColors;
	now: number;
	columns: number;
	live?: boolean;
	last?: boolean;
}) {
	const { entries, running, start, shows, settles, done, cd } = transcript;
	const typing = now < shows[0]!;
	// Long lines wrap like a terminal's, continuing after the gutter (`│  `, `$ `) instead of under it.
	const wrap = `${live ? "code-swap " : ""}whitespace-pre-wrap [overflow-wrap:anywhere]`;
	const row = `${wrap} pl-[3ch] [text-indent:-3ch]`;
	const shell = `${wrap} pl-[2ch] [text-indent:-2ch]`;
	const tone = (name: Tone) => ({ color: colors[name] });
	const entered = cd !== undefined && now >= cd.enter;
	return (
		<>
			<div className="whitespace-pre-wrap pl-[2ch] [overflow-wrap:anywhere] [text-indent:-2ch]">
				<span style={tone("dim")}>$ </span>
				<Typed
					tokens={tokens}
					chars={Math.max(0, Math.floor((now - start) / CHAR_MS))}
				/>
				{typing ? <Cursor /> : null}
			</div>
			{entries.map((line, at) => {
				if (now < shows[at]!) return null;
				if (isNote(line)) {
					return (
						<NoteRows
							key={at}
							row={line}
							columns={columns}
							colors={colors}
							className={`${live ? "code-swap " : ""}whitespace-pre`}
						/>
					);
				}
				if (isPrompt(line)) {
					return (
						<PromptRows
							key={at}
							prompt={line}
							elapsed={now - shows[at]!}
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
								<span style={line.tone ? tone(line.tone) : undefined}>
									{line.text}
								</span>
							</>
						)}
					</div>
				);
			})}
			{running || !last || now < done ? null : (
				<div data-phase="in" className={shell}>
					<span style={tone("dim")}>$ </span>
					{cd && now >= cd.start
						? `cd ${cd.dir}`.slice(0, Math.floor((now - cd.start) / CHAR_MS))
						: null}
					{entered ? null : <Cursor />}
				</div>
			)}
			{entered ? (
				<div data-phase="in" className={shell}>
					<span style={tone("dim")}>$ </span>
					<Cursor />
				</div>
			) : null}
		</>
	);
}

/** Every run but init, finished, sets the window's height; init runs longer than that and scrolls. */
const SIZER_IDS = TRANSCRIPT_IDS.filter((id) => id !== "init");

/**
 * Replays a CLI run: the command types in, then the output prints line by line and holds. The window
 * stays put when `id` changes; only the lines swap. Its height is fixed, so a longer run scrolls and
 * keeps the newest line in view. `playing` pauses and resumes the run.
 */
function CliTerminal({
	id,
	replay,
	playing,
	commands,
	colors,
}: {
	id: TranscriptId;
	/** Changes when the open row is picked again; the run restarts from the top. */
	replay: number;
	playing: boolean;
	commands: Commands;
	colors: TerminalColors;
}) {
	const panelRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const clock = useRef(0);
	const [ms, setMs] = useState(0);
	const [leavingMs, setLeavingMs] = useState(0);
	const probeRef = useRef<HTMLDivElement>(null);
	// How many characters fit on a line; unbounded until measured, so the server renders notes at full width.
	const [columns, setColumns] = useState(Number.POSITIVE_INFINITY);
	// A replay swaps the run for itself, so it restarts like a swap to another run.
	const {
		shown: showing,
		leaving,
		phase,
		reduced,
	} = useSwap(
		{ id, replay },
		(a, b) => a.id === b.id && a.replay === b.replay,
		{
			mustHide: () => (panelRef.current?.scrollTop ?? 0) > 0,
			// The clock restarts in the same render as the swap, so the new run never shows the old run's time.
			onSwap: () => {
				setLeavingMs(ms);
				setMs(0);
				clock.current = 0;
				if (contentRef.current) contentRef.current.style.minHeight = "";
				if (panelRef.current) panelRef.current.scrollTop = 0;
			},
		},
	);
	const shown = showing.id;
	const now = reduced ? Infinity : ms;
	const { cwd, cd, end } = TRANSCRIPTS[shown];
	// Built once, not on every tick of the replay clock.
	const sizers = useMemo(
		() =>
			SIZER_IDS.map((other) => (
				<div key={other} className="[grid-area:1/1] px-5">
					<Run
						transcript={TRANSCRIPTS[other]}
						tokens={commands[other]}
						colors={colors}
						now={Infinity}
						columns={columns}
					/>
				</div>
			)),
		[commands, colors, columns],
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
	}, [playing, reduced, showing, end]);

	// Follows the newest line while the run plays; once it stops changing the visitor can scroll back.
	useLayoutEffect(() => {
		const panel = panelRef.current;
		const content = contentRef.current;
		if (!panel || !content) return;
		// A terminal never scrolls back down: when a prompt collapses its rows go blank and later output
		// fills them, so the content keeps the tallest height it has reached.
		content.style.minHeight = `${content.offsetHeight}px`;
		panel.scrollTop = panel.scrollHeight;
	}, [showing, now, columns]);

	// Lines rewrap when the window's width or font changes, so the held height no longer fits; start it over.
	useLayoutEffect(() => {
		const panel = panelRef.current;
		const content = contentRef.current;
		const probe = probeRef.current;
		const cell = probe?.firstElementChild;
		if (!panel || !content || !probe || !(cell instanceof HTMLElement)) return;
		const measure = () => {
			const style = getComputedStyle(probe);
			const inner =
				probe.clientWidth -
				Number.parseFloat(style.paddingLeft) -
				Number.parseFloat(style.paddingRight);
			const ch = cell.getBoundingClientRect().width;
			if (ch > 0) setColumns(Math.max(1, Math.floor(inner / ch + 0.001)));
		};
		measure();
		const observer = new ResizeObserver(() => {
			content.style.minHeight = "";
			measure();
			panel.scrollTop = panel.scrollHeight;
		});
		observer.observe(panel);
		// The probe's 1ch cell resizes when the web font loads.
		observer.observe(cell);
		return () => observer.disconnect();
	}, []);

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
				<span className="truncate font-mono text-xs">
					{cd && now >= cd.enter ? `${cwd}/${cd.dir}` : cwd}
				</span>
			</div>
			<div className="relative">
				<div
					aria-hidden="true"
					inert
					className="scrollbar-subtle invisible grid grid-cols-[minmax(0,1fr)] overflow-hidden [scrollbar-gutter:stable] py-4 font-mono text-[0.8125rem] leading-normal"
				>
					{sizers}
				</div>
				<div
					ref={panelRef}
					tabIndex={0}
					aria-label={TRANSCRIPTS[shown].command}
					className="scrollbar-subtle absolute inset-0 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable] outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset"
				>
					<div
						ref={contentRef}
						className="grid grid-cols-[minmax(0,1fr)] py-4 font-mono text-[0.8125rem] leading-normal"
					>
						{/* Measures how many characters fit on a line, so note boxes fit like clack's do. */}
						<div
							ref={probeRef}
							aria-hidden="true"
							className="invisible h-0 overflow-hidden px-5 [grid-area:1/1]"
						>
							<div className="w-[1ch]" />
						</div>
						{leaving ? (
							<div
								aria-hidden="true"
								inert
								className="code-leaving [grid-area:1/1] px-5"
							>
								<Run
									columns={columns}
									transcript={TRANSCRIPTS[leaving.id]}
									tokens={commands[leaving.id]}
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
								columns={columns}
								key={`${shown}-${showing.replay}`}
								transcript={TRANSCRIPTS[shown]}
								tokens={commands[shown]}
								colors={colors}
								now={now}
								live
							/>
						</div>
					</div>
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
			stage={(index, playing, replay) => (
				<CliTerminal
					id={views[index]?.id ?? "init"}
					replay={replay}
					playing={playing}
					commands={commands}
					colors={colors}
				/>
			)}
		/>
	);
}
