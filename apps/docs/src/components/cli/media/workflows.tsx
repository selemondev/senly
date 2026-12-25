"use client";

import { buttonVariants } from "@senly/ui/react/button";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "@/components/landing/kit/cn";
import { FrameDots } from "@/components/landing/kit/frame";
import { runCommand } from "@/components/landing/kit/install-command";
import { usePackageManager } from "@/components/landing/kit/package-manager";
import { TabRing } from "@/components/landing/kit/tab-ring";
import { nextTabIndex } from "@/components/landing/kit/tabs";
import { usePlayback } from "@/components/landing/kit/use-playback";

import { Commands } from "../sections/commands";
import { TerminalBackdrop } from "./terminal-backdrop";

import "./workflows.css";

const workflows = [
	{
		id: "payments",
		title: "Test payments",
		link: "Read the trigger reference",
		href: "/docs/cli/trigger",
		group: "Testing",
	},
	{
		id: "migrations",
		title: "Safe migrations",
		link: "Explore Schema migrations",
		href: "/docs/schema/guides/migrations",
		group: "Database",
	},
	{
		id: "checks",
		title: "Setup checks",
		link: "Read the doctor reference",
		href: "/docs/cli/doctor",
		group: "Project",
	},
	{
		id: "agents",
		title: "Coding agents",
		link: "Read the ai reference",
		href: "/docs/cli/ai",
		group: "Agents",
	},
] as const;

type Workflow = (typeof workflows)[number];
export interface DemoRun {
	command: string;
	detail: string;
	steps: { pending: string; text: string; tone: "ok" | "warn" }[];
}

// Type in bursts with a little more time to reach punctuation and start flags.
function keystrokeDelay(command: string, position: number) {
	const current = command[position];
	const previous = command[position - 1];
	if (current === "-" && previous === " ") return 180;
	if (previous === " ") return 104;
	if (current && '@/."'.includes(current)) return 82;
	if (current === previous) return 35;
	return 30 + ((position * 17 + (current?.charCodeAt(0) ?? 0)) % 32);
}

const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
function Spinner() {
	const [frame, setFrame] = useState(0);
	useEffect(() => {
		const timer = setInterval(
			() => setFrame((f) => (f + 1) % frames.length),
			80,
		);
		return () => clearInterval(timer);
	}, []);
	return (
		<span className="text-violet-600 dark:text-violet-400">
			{frames[frame]}
		</span>
	);
}

function TypedCommand({ command, typed }: { command: string; typed: number }) {
	// Reserve each word's width from its first keystroke so it wraps only once.
	const quote = command.indexOf('"');
	return (
		<span>
			{typed === 0 && <span className="cli-caret" />}
			{Array.from(command.matchAll(/\S+| +/g), ({ 0: word, index }) => {
				if (index >= typed) return null;
				const part = word.slice(0, typed - index);
				const last = index + part.length === typed && typed < command.length;
				return (
					<span
						key={index}
						className={cn(
							index === 0 && "text-violet-700 dark:text-violet-300",
							(word.startsWith("--") || (quote >= 0 && index >= quote)) &&
								"text-(--senly-color-info-subtle-foreground)",
						)}
						style={
							part.length < word.length
								? { display: "inline-block", minWidth: word.length + "ch" }
								: undefined
						}
					>
						{part}
						{last && <span key={typed} className="cli-caret" />}
					</span>
				);
			})}
		</span>
	);
}

function CompletionMark({
	failed,
	command = false,
}: {
	failed: boolean;
	command?: boolean;
}) {
	const subject = command ? "Command" : "Step";
	return (
		<span
			role="img"
			aria-label={subject + (failed ? " failed" : " succeeded")}
			className={cn(
				"cli-settle inline-block shrink-0 w-[1ch]",
				command && "cli-completion ml-[1ch] font-semibold",
				failed
					? "text-(--senly-color-destructive-subtle-foreground)"
					: "text-(--senly-color-success-subtle-foreground)",
			)}
		>
			{failed ? "✗" : "✓"}
		</span>
	);
}

function Preview({
	workflow,
	run,
	onProgress,
}: {
	workflow: Workflow;
	run: DemoRun;
	onProgress: (progress: number) => void;
}) {
	const panel = useRef<HTMLDivElement>(null);
	const [manager] = usePackageManager();
	const runner = runCommand(manager, "@senlys/cli@next");
	const command = run.command.replace("npx @senlys/cli@next", runner);
	const detail = run.detail.replace("npx @senlys/cli@next", runner);
	const [typed, setTyped] = useState(0);
	const [index, setIndex] = useState(-1);
	const [settling, setSettling] = useState(false);

	const done = index === run.steps.length;
	const failed = run.steps.some((step) => step.tone === "warn");
	useEffect(() => {
		const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
		let timer: ReturnType<typeof setTimeout>;
		let count = 0;
		let step = 0;
		function tick() {
			if (count < run.command.length) {
				setTyped(++count);
				if (count % 5 === 1) onProgress((0.4 * count) / run.command.length);
				timer = setTimeout(
					tick,
					count === run.command.length
						? 240
						: keystrokeDelay(run.command, count),
				);
			} else {
				setSettling(false);
				setIndex(step);
				onProgress(
					step === run.steps.length ? 1 : 0.4 + (0.6 * step) / run.steps.length,
				);
				const next = run.steps[step++];
				if (next) {
					timer = setTimeout(
						() => {
							setSettling(true);
							timer = setTimeout(tick, 100);
						},
						460 + next.pending.length * 12,
					);
				}
			}
		}
		const observer = new IntersectionObserver(
			([entry]) => {
				if (!entry || entry.intersectionRatio < 0.25) return;
				observer.disconnect();
				tick();
			},
			{ threshold: 0.25 },
		);
		function finish() {
			observer.disconnect();
			clearTimeout(timer);
			setTyped(run.command.length);
			setSettling(false);
			setIndex(run.steps.length);
		}
		if (motion.matches) finish();
		else if (panel.current) observer.observe(panel.current);
		motion.addEventListener("change", finish);
		return () => {
			observer.disconnect();
			clearTimeout(timer);
			motion.removeEventListener("change", finish);
		};
	}, [run, onProgress]);
	return (
		<div
			ref={panel}
			className="overflow-hidden rounded-(--senly-radius-surface) bg-fd-card text-fd-foreground shadow-(--senly-shadow-floating)"
		>
			<div className="relative flex h-10 items-center justify-center border-b border-fd-border bg-fd-muted/40 text-fd-muted-foreground">
				<span className="absolute left-4">
					<FrameDots colored />
				</span>
				<span
					translate="no"
					className="font-mono text-(length:--senly-text-sm)"
				>
					acme-billing<span className="max-[360px]:hidden"> — zsh</span>
				</span>
			</div>
			<div
				role="region"
				aria-label={workflow.title + " output"}
				aria-busy={!done}
				className="cli-session min-h-[25rem] px-4 py-5 font-mono text-[0.8125rem] leading-6 tabular-nums sm:min-h-[18rem] sm:px-6 sm:py-6 sm:text-sm"
			>
				<div className="mb-3 flex gap-[1ch]">
					<span aria-hidden="true" className="font-medium text-brand-text">
						%
					</span>
					<code
						translate="no"
						className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]"
					>
						<TypedCommand
							command={command}
							typed={Math.round((typed / run.command.length) * command.length)}
						/>
						{done && <CompletionMark command failed={failed} />}
					</code>
				</div>
				{run.steps.map(({ text, pending, tone }, i) => {
					if (i > index) return null;
					const busy = i === index;
					return (
						<div
							key={pending}
							data-phase={
								busy ? (settling ? "leaving" : "pending") : "complete"
							}
							className="cli-step flex gap-[1ch]"
						>
							{busy ? (
								<span aria-hidden="true" className="w-[1ch] shrink-0">
									<Spinner />
								</span>
							) : (
								<CompletionMark failed={tone === "warn"} />
							)}
							<span
								key={busy ? "running" : "complete"}
								className="min-w-0 sm:whitespace-pre-wrap [overflow-wrap:anywhere]"
							>
								{busy ? pending + "…" : text}
							</span>
						</div>
					);
				})}
				{done && (
					<div className="cli-result">
						<div
							role="status"
							className={cn(
								"mt-3 flex gap-[1ch] font-medium [overflow-wrap:anywhere]",
								failed
									? "text-(--senly-color-warning-subtle-foreground)"
									: "text-(--senly-color-success-subtle-foreground)",
							)}
						>
							<span aria-hidden="true" className="w-[1ch] shrink-0">
								{failed ? "!" : "✓"}
							</span>
							<span>{detail}</span>
						</div>
						<div
							aria-hidden="true"
							className="cli-prompt mt-3 font-medium text-brand-text"
						>
							%{" "}
							<span className="cli-ready inline-block h-[1.125em] w-[1ch] align-text-bottom bg-brand" />
						</div>
					</div>
				)}
			</div>
		</div>
	);
}

export function Workflows({ runs }: { runs: Record<Workflow["id"], DemoRun> }) {
	const root = useRef<HTMLDivElement>(null);
	const tabs = useRef<(HTMLButtonElement | null)[]>([]);
	const [current, setCurrent] = useState(0);
	const [progress, setProgress] = useState(0);
	const [focused, setFocused] = useState(false);
	const [hovered, setHovered] = useState(false);
	const [open, setOpen] = useState(false);
	const { active, reduced } = usePlayback(root);
	const selected = workflows[current]!;
	const canAdvance = active && !reduced && !focused && !hovered && !open;
	useEffect(() => {
		if (!canAdvance || progress < 1) return;
		const timer = setTimeout(() => {
			setProgress(0);
			setCurrent((i) => (i + 1) % workflows.length);
		}, 3200);
		return () => clearTimeout(timer);
	}, [canAdvance, progress]);
	function select(index: number) {
		if (current !== index) {
			setProgress(0);
			setCurrent(index);
		}
		tabs.current[index]?.focus({ preventScroll: true });
	}
	useEffect(() => {
		function followHash() {
			const target = workflows.find((w) => w.id === location.hash.slice(1));
			if (target) {
				setCurrent(workflows.indexOf(target));
				setProgress(0);
				document.getElementById("workflows")?.scrollIntoView();
			}
		}
		followHash();
		window.addEventListener("hashchange", followHash);
		return () => window.removeEventListener("hashchange", followHash);
	}, []);
	return (
		<div
			id="workflows"
			ref={root}
			className="relative min-w-0 scroll-mt-16 [overflow-anchor:none]"
			onPointerEnter={(event) => {
				if (event.pointerType === "mouse") setHovered(true);
			}}
			onPointerLeave={() => setHovered(false)}
			onFocus={() => setFocused(true)}
			onBlur={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget))
					setFocused(false);
			}}
		>
			<div
				role="tablist"
				aria-label="CLI workflows"
				className="hero-stage__ring relative z-10 mx-auto -mb-6 grid w-[calc(100%-1rem)] max-w-3xl grid-cols-2 gap-0.5 rounded-[14px] bg-fd-card p-1 sm:w-[calc(100%-2rem)] sm:grid-cols-4"
				onKeyDown={(event) => {
					const next = nextTabIndex(event.key, current, workflows.length);
					if (next === null) return;
					event.preventDefault();
					select(next);
				}}
			>
				{workflows.map((w, i) => (
					<button
						key={w.id}
						ref={(node) => {
							tabs.current[i] = node;
						}}
						id={"cli-tab-" + w.id}
						role="tab"
						type="button"
						aria-selected={current === i}
						aria-controls="cli-output"
						tabIndex={current === i ? 0 : -1}
						onClick={() => select(i)}
						className={cn(
							"flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-[10px] px-1 text-[0.8125rem] font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand motion-reduce:transition-none sm:gap-2 sm:text-sm lg:text-base",
							current === i
								? "hero-stage__pill text-fd-foreground"
								: "text-fd-foreground/80 hover:text-fd-foreground",
						)}
					>
						<TabRing
							showOnMobile
							selected={current === i}
							progress={reduced ? 0 : progress}
						/>
						{w.title}
					</button>
				))}
			</div>
			<div
				role="tabpanel"
				id="cli-output"
				aria-labelledby={"cli-tab-" + selected.id}
			>
				<TerminalBackdrop attached>
					<Preview
						key={selected.id}
						workflow={selected}
						run={runs[selected.id]}
						onProgress={setProgress}
					/>
				</TerminalBackdrop>
				<div className="cli-actions relative mt-2 flex flex-wrap items-center justify-between gap-2 bg-fd-background text-fd-muted-foreground">
					<a
						href={selected.href}
						className={buttonVariants({ variant: "ghost" })}
					>
						{selected.link} <ArrowUpRight size={16} />
					</a>
					<Commands group={selected.group} open={open} setOpen={setOpen} />
				</div>
			</div>
		</div>
	);
}
