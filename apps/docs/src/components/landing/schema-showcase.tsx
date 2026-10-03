"use client";

import { AnimatePresence, motion } from "motion/react";
import {
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	type KeyboardEvent,
} from "react";

import { cn, usePlayback } from "@/components/landing/kit/client";

export type SqlDialect = "postgres" | "mysql";

export interface ShowcaseLine {
	html: string;
	width: number;
	indent: number;
	pair: number | null;
}

export interface TableColumn {
	name: string;
	type: string;
	flag: "primary key" | "unique" | "default" | null;
	sqlLine: number;
}

export interface DialectOutput {
	lines: ShowcaseLine[];
	columns: TableColumn[];
}

const DIALECTS: { id: SqlDialect; label: string }[] = [
	{ id: "postgres", label: "Postgres" },
	{ id: "mysql", label: "MySQL" },
];

const CHARS_PER_SECOND = 230;
const GENERATE_SECONDS = 0.55;
const LINE_SECONDS = 0.085;
const HOLD_SECONDS = 3;
const PAIR_GLOW_SECONDS = 0.35;
const LINE_HEIGHT_EM = 1.75;
const WRAP_INDENT = 4;
const GLOW = "bg-[#ff5800]/[0.09] shadow-[inset_2px_0_0_#ff5800]";

type Phase = "typing" | "generating" | "streaming" | "done";

interface Playhead {
	typed: number;
	dialect: number;
	phase: Phase;
	shown: number;
	run: number;
	current: number | null;
	animated: boolean;
}

function sameFrame(a: Playhead, b: Playhead): boolean {
	return (
		a.typed === b.typed &&
		a.dialect === b.dialect &&
		a.phase === b.phase &&
		a.shown === b.shown &&
		a.run === b.run &&
		a.current === b.current &&
		a.animated === b.animated
	);
}

function SqlRow({
	line,
	number,
	glowing = false,
}: {
	line: ShowcaseLine;
	number: number;
	glowing?: boolean;
}) {
	const hang = `${line.indent + WRAP_INDENT}ch`;
	return (
		<div
			className={cn(
				"flex pr-4 transition-[background-color,box-shadow] duration-300",
				glowing && GLOW,
			)}
		>
			<span
				aria-hidden="true"
				className="w-9 shrink-0 pr-3 text-right text-white/25 select-none tabular-nums"
			>
				{number}
			</span>
			<span
				className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]"
				style={{ paddingLeft: hang, textIndent: `-${hang}` }}
				dangerouslySetInnerHTML={{ __html: line.html || " " }}
			/>
		</div>
	);
}

function TablePreview({
	name,
	dialect,
	columns,
	lit,
	glowing,
	reduced,
}: {
	name: string;
	dialect: string;
	columns: TableColumn[];
	lit: (column: TableColumn) => boolean;
	glowing: (column: TableColumn) => boolean;
	reduced: boolean;
}) {
	return (
		<div className="mx-4 mt-auto mb-4 hidden overflow-hidden rounded-xl border border-white/[0.07] bg-white/[0.02] lg:block">
			<div className="flex h-9 items-center justify-between gap-3 border-b border-white/[0.06] px-3 text-xs">
				<span className="flex items-center gap-2 font-mono text-white/80">
					<svg
						aria-hidden="true"
						viewBox="0 0 16 16"
						className="size-3.5 text-white/45"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.25"
					>
						<rect x="2" y="2.5" width="12" height="11" rx="2" />
						<path d="M2 6.5h12M6 6.5v7" />
					</svg>
					{name}
				</span>
				<span className="text-white/45 tabular-nums">
					{columns.length} columns · {dialect}
				</span>
			</div>
			<ul className="py-1 font-mono text-xs">
				{columns.map((column) => (
					<li
						key={column.name}
						className={cn(
							"grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-3 px-3 py-[5px] transition-[opacity,background-color,box-shadow] duration-300",
							lit(column) ? "opacity-100" : "opacity-35",
							glowing(column) && GLOW,
						)}
					>
						<span className="truncate text-white/85">{column.name}</span>
						<span className="relative h-[1.25em] overflow-hidden">
							<AnimatePresence initial={false} mode="popLayout">
								<motion.span
									key={column.type}
									className="absolute inset-0 truncate text-[#79b8ff]"
									initial={reduced ? false : { opacity: 0, y: 8 }}
									animate={{ opacity: 1, y: 0 }}
									exit={reduced ? undefined : { opacity: 0, y: -8 }}
									transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
								>
									{column.type}
								</motion.span>
							</AnimatePresence>
						</span>
						<span
							className={cn(
								"rounded-md px-1.5 py-0.5 text-[11px] leading-none",
								column.flag === null
									? "invisible"
									: column.flag === "primary key"
										? "bg-white/[0.08] text-white/80"
										: "bg-white/[0.04] text-white/55",
							)}
						>
							{column.flag ?? "default"}
						</span>
					</li>
				))}
			</ul>
		</div>
	);
}

export function SchemaShowcase({
	fileName,
	tableName,
	typescript,
	sql,
}: {
	fileName: string;
	tableName: string;
	typescript: ShowcaseLine[];
	sql: Record<SqlDialect, DialectOutput>;
}) {
	const baseId = useId();
	const rootRef = useRef<HTMLDivElement>(null);
	const barRef = useRef<HTMLSpanElement>(null);
	const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
	const { active, reduced } = usePlayback(rootRef);

	const outputs = useMemo(() => DIALECTS.map(({ id }) => sql[id]), [sql]);
	const starts = useMemo(() => {
		const offsets: number[] = [];
		let total = 0;
		for (const line of typescript) {
			offsets.push(total);
			total += line.width + 1;
		}
		return { offsets, total };
	}, [typescript]);
	const longestOutput = Math.max(
		...outputs.map((output) => output.lines.length),
	);
	const typingEnd = starts.total / CHARS_PER_SECOND;
	const period = GENERATE_SECONDS + longestOutput * LINE_SECONDS + HOLD_SECONDS;

	const finished = (dialect: number): Playhead => ({
		typed: starts.total,
		dialect,
		phase: "done",
		shown: outputs[dialect]?.lines.length ?? 0,
		run: 0,
		current: null,
		animated: false,
	});

	const playheadAt = (seconds: number): Playhead => {
		const typed = Math.min(
			starts.total,
			Math.floor(seconds * CHARS_PER_SECOND),
		);
		if (seconds < typingEnd)
			return {
				typed,
				dialect: 0,
				phase: "typing",
				shown: 0,
				run: 0,
				current: null,
				animated: true,
			};
		const elapsed = seconds - typingEnd;
		const run = Math.floor(elapsed / period);
		const within = elapsed - run * period;
		const dialect = run % DIALECTS.length;
		const lines = outputs[dialect]?.lines.length ?? 0;
		if (within < GENERATE_SECONDS)
			return {
				typed,
				dialect,
				phase: "generating",
				shown: 0,
				run,
				current: null,
				animated: true,
			};
		const streamed = within - GENERATE_SECONDS;
		const shown = Math.min(lines, Math.floor(streamed / LINE_SECONDS) + 1);
		const streaming = streamed < lines * LINE_SECONDS;
		const glowing = streamed < lines * LINE_SECONDS + PAIR_GLOW_SECONDS;
		return {
			typed,
			dialect,
			phase: streaming ? "streaming" : "done",
			shown,
			run,
			current: glowing ? shown - 1 : null,
			animated: true,
		};
	};

	// The first dialect's slot also covers the typing, so its bar fills once per visible tab.
	const slotProgress = (seconds: number): number =>
		seconds < typingEnd + period
			? seconds / (typingEnd + period)
			: ((seconds - typingEnd) % period) / period;

	const [frame, setFrame] = useState<Playhead>(() => finished(0));
	const clock = useRef<number | null>(null);

	// Server and no-JS render the finished frame; clients rewind once on mount, before playback.
	useEffect(() => {
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
		clock.current = 0;
		setFrame(playheadAt(0));
	}, []);

	useEffect(() => {
		if (!reduced) return;
		clock.current = null;
		setFrame((current) => finished(current.dialect));
	}, [reduced]);

	useEffect(() => {
		if (!active || reduced || clock.current === null) return;
		let last = performance.now();
		let handle = requestAnimationFrame(function tick(now) {
			if (clock.current === null) return;
			clock.current += (now - last) / 1000;
			last = now;
			const next = playheadAt(clock.current);
			setFrame((current) => (sameFrame(current, next) ? current : next));
			if (barRef.current)
				barRef.current.style.transform = `scaleX(${slotProgress(clock.current)})`;
			handle = requestAnimationFrame(tick);
		});
		return () => cancelAnimationFrame(handle);
	}, [active, reduced]);

	function choose(index: number) {
		clock.current = null;
		setFrame(finished(index));
	}

	function onTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const last = DIALECTS.length - 1;
		const current = frame.dialect;
		const next =
			event.key === "ArrowRight"
				? current === last
					? 0
					: current + 1
				: event.key === "ArrowLeft"
					? current === 0
						? last
						: current - 1
					: event.key === "Home"
						? 0
						: event.key === "End"
							? last
							: null;
		if (next === null) return;
		event.preventDefault();
		choose(next);
		tabRefs.current[next]?.focus();
	}

	const output = outputs[frame.dialect] ?? { lines: [], columns: [] };
	const pairedLine =
		frame.current === null ? null : (output.lines[frame.current]?.pair ?? null);
	const caretLine = frame.animated
		? Math.max(
				0,
				starts.offsets.findLastIndex((offset) => offset <= frame.typed),
			)
		: null;
	const status =
		frame.phase === "typing"
			? null
			: frame.phase === "done"
				? "Generated"
				: "Generating";
	const autoplay = frame.animated && !reduced;

	return (
		<div ref={rootRef} className="relative isolate">
			<div
				aria-hidden="true"
				className="pointer-events-none absolute inset-x-0 -inset-y-10 -z-10 bg-[radial-gradient(rgb(255_255_255/0.07)_1px,transparent_1px)] [background-size:18px_18px] [mask-image:radial-gradient(ellipse_at_center,black_35%,transparent_75%)] xl:-inset-x-6"
			/>
			<div
				aria-hidden="true"
				className="pointer-events-none absolute inset-x-[20%] -bottom-6 -z-10 h-24 rounded-full bg-[#ff5800]/20 blur-3xl"
			/>
			<div
				data-senly-theme="dark"
				className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#18181c] text-[#e1e4e8] shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_32px_80px_-40px_rgb(0_0_0/0.8)]"
			>
				<span
					aria-hidden="true"
					className="pointer-events-none absolute inset-x-[12%] top-0 z-10 h-px bg-gradient-to-r from-transparent via-[#ff5800]/70 to-transparent"
				/>
				<div className="grid lg:grid-cols-[max-content_minmax(0,1fr)]">
					<div className="flex min-w-0 flex-col">
						<div className="flex h-12 items-center gap-3 border-b border-white/[0.06] px-4 text-white/55">
							<span aria-hidden="true" className="flex items-center gap-1.5">
								<span className="size-2.5 rounded-full bg-white/15" />
								<span className="size-2.5 rounded-full bg-white/15" />
								<span className="size-2.5 rounded-full bg-white/15" />
							</span>
							<span className="font-mono text-xs text-white/70">
								{fileName}
							</span>
						</div>
						<div
							role="region"
							aria-label={fileName}
							tabIndex={0}
							className="relative shrink-0 overflow-x-auto py-4 font-mono text-[12.5px] leading-[1.75] [tab-size:2] outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset"
							style={{
								height: `calc(${typescript.length * LINE_HEIGHT_EM}em + 2rem)`,
							}}
						>
							<div className="min-w-max">
								{typescript.map((line, index) => {
									const typed = Math.max(
										0,
										Math.min(
											line.width,
											frame.typed - (starts.offsets[index] ?? 0),
										),
									);
									const started =
										!frame.animated ||
										(starts.offsets[index] ?? 0) <= frame.typed;
									const partial = frame.animated && typed < line.width;
									return (
										<div
											key={index}
											className={cn(
												"flex pr-4 transition-[background-color,box-shadow] duration-300",
												pairedLine === index && GLOW,
											)}
										>
											<span
												aria-hidden="true"
												className={cn(
													"w-9 shrink-0 pr-3 text-right text-white/25 select-none tabular-nums",
													!started && "invisible",
												)}
											>
												{index + 1}
											</span>
											<span className="relative whitespace-pre">
												<span
													className={cn("block", !started && "invisible")}
													style={
														partial
															? {
																	clipPath: `inset(0 calc(100% - ${typed}ch) 0 0)`,
																}
															: undefined
													}
													dangerouslySetInnerHTML={{
														__html: line.html || " ",
													}}
												/>
												{caretLine === index ? (
													<span
														aria-hidden="true"
														className={cn(
															"absolute top-[0.2em] h-[1.35em] w-[2px] rounded-full bg-[#ff5800]",
															frame.phase !== "typing" &&
																"animate-[schema-caret_1.1s_steps(1)_infinite]",
															!active && "[animation-play-state:paused]",
														)}
														style={{ left: `${typed}ch` }}
													/>
												) : null}
											</span>
										</div>
									);
								})}
							</div>
						</div>
						<TablePreview
							name={tableName}
							dialect={DIALECTS[frame.dialect]?.label ?? ""}
							columns={output.columns}
							lit={(column) => column.sqlLine < frame.shown}
							glowing={(column) => frame.current === column.sqlLine}
							reduced={reduced}
						/>
					</div>

					<div className="relative min-w-0 border-t border-white/[0.06] bg-[#141417] lg:border-t-0 lg:border-l">
						{frame.phase === "generating" ? (
							<>
								<motion.span
									key={`v-${frame.run}`}
									aria-hidden="true"
									className="pointer-events-none absolute top-0 -left-px z-10 hidden h-28 w-px bg-gradient-to-b from-transparent via-[#ff5800] to-transparent shadow-[0_0_12px_#ff5800] lg:block"
									initial={{ y: "-100%", opacity: 0 }}
									animate={{ y: "320%", opacity: [0, 1, 1, 0] }}
									transition={{ duration: GENERATE_SECONDS, ease: "easeInOut" }}
								/>
								<motion.span
									key={`h-${frame.run}`}
									aria-hidden="true"
									className="pointer-events-none absolute -top-px left-0 z-10 h-px w-28 bg-gradient-to-r from-transparent via-[#ff5800] to-transparent shadow-[0_0_12px_#ff5800] lg:hidden"
									initial={{ x: "-100%", opacity: 0 }}
									animate={{ x: "320%", opacity: [0, 1, 1, 0] }}
									transition={{ duration: GENERATE_SECONDS, ease: "easeInOut" }}
								/>
							</>
						) : null}
						<div className="flex h-12 items-center justify-between gap-3 border-b border-white/[0.06] pr-3 pl-2">
							<div
								role="tablist"
								aria-label="SQL dialect"
								onKeyDown={onTabKeyDown}
								className="flex items-center gap-2"
							>
								{DIALECTS.map((dialect, index) => {
									const selected = index === frame.dialect;
									return (
										<button
											key={dialect.id}
											ref={(node) => {
												tabRefs.current[index] = node;
											}}
											id={`${baseId}-tab-${dialect.id}`}
											type="button"
											role="tab"
											aria-selected={selected}
											aria-controls={`${baseId}-sql`}
											tabIndex={selected ? 0 : -1}
											onClick={() => choose(index)}
											className={cn(
												"group relative inline-flex h-11 min-w-11 items-center justify-center px-1 text-[13px] font-medium outline-none transition-colors",
												selected
													? "text-white"
													: "text-white/50 hover:text-white/80",
											)}
										>
											{selected ? (
												<motion.span
													layoutId={`${baseId}-pill`}
													aria-hidden="true"
													className="absolute inset-x-0 inset-y-1.5 overflow-hidden rounded-lg border border-white/10 bg-white/[0.07] shadow-[inset_0_1px_0_rgb(255_255_255/0.06)]"
													transition={
														reduced
															? { duration: 0 }
															: { type: "spring", bounce: 0.15, duration: 0.35 }
													}
												>
													{autoplay ? (
														<span className="absolute inset-x-0 bottom-0 h-0.5 bg-white/10">
															<span
																ref={barRef}
																data-autotabs-progress=""
																className="absolute inset-0 origin-left bg-brand"
																style={{ transform: "scaleX(0)" }}
															/>
														</span>
													) : null}
												</motion.span>
											) : null}
											<span className="relative px-2.5 group-focus-visible:rounded-md group-focus-visible:ring-2 group-focus-visible:ring-brand">
												{dialect.label}
											</span>
										</button>
									);
								})}
							</div>
							<span
								aria-hidden="true"
								className={cn(
									"inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-opacity duration-200",
									status === null && "opacity-0",
									status === "Generated"
										? "bg-[var(--senly-color-success-subtle)] text-[var(--senly-color-success-subtle-foreground)]"
										: "bg-white/[0.06] text-white/70",
								)}
							>
								{status === "Generated" ? (
									<svg
										viewBox="0 0 16 16"
										className="size-3.5"
										fill="none"
										stroke="currentColor"
										strokeWidth="1.75"
										strokeLinecap="round"
										strokeLinejoin="round"
									>
										<path d="M3.5 8.5l3 3 6-6.5" />
									</svg>
								) : status === "Generating" && active ? (
									<span className="size-3 animate-spin rounded-full border-[1.5px] border-white/20 border-t-[#ff5800]" />
								) : (
									<span className="size-3 rounded-full border-[1.5px] border-white/20" />
								)}
								{status ?? "Generating"}
							</span>
						</div>
						<div
							id={`${baseId}-sql`}
							role="tabpanel"
							aria-labelledby={`${baseId}-tab-${DIALECTS[frame.dialect]?.id}`}
							tabIndex={0}
							className="grid py-4 font-mono text-[12.5px] leading-[1.75] outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset"
						>
							{outputs.map((reserve, dialect) => (
								<div
									key={dialect}
									aria-hidden="true"
									className="invisible [grid-area:1/1]"
								>
									{reserve.lines.map((line, index) => (
										<SqlRow key={index} line={line} number={index + 1} />
									))}
								</div>
							))}
							<div className="[grid-area:1/1]">
								{output.lines.map((line, index) => (
									<motion.div
										key={`${frame.dialect}-${index}`}
										initial={false}
										animate={{ opacity: index < frame.shown ? 1 : 0.32 }}
										transition={{
											duration: reduced ? 0 : 0.22,
											ease: [0.16, 1, 0.3, 1],
										}}
									>
										<SqlRow
											line={line}
											number={index + 1}
											glowing={frame.current === index && line.pair !== null}
										/>
									</motion.div>
								))}
							</div>
						</div>
					</div>
				</div>
			</div>
			<style>{`@keyframes schema-caret { 0%, 100% { opacity: 1 } 50% { opacity: 0 } }`}</style>
		</div>
	);
}
