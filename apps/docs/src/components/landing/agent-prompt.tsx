"use client";

import { Button } from "@senly/ui/react/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@senly/ui/react/dialog";
import { Textarea } from "@senly/ui/react/textarea";
import {
	AlertCircle,
	ArrowUpRight,
	Check,
	ChevronRight,
	Copy,
} from "lucide-react";
import {
	type ReactNode,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import claude from "simple-icons/icons/claude.svg?url";
import cursor from "simple-icons/icons/cursor.svg?url";
import copilot from "simple-icons/icons/githubcopilot.svg?url";
import mcp from "simple-icons/icons/modelcontextprotocol.svg?url";

import { isInlineCommand } from "../../lib/inline-command";
import {
	billingPrompt,
	billingRequest,
	billingSteps,
	explorationPrompt,
	type PromptStep,
	promptCommandBlocks,
} from "./billing-prompt";
import { PackageManagerLogo } from "./kit/package-manager-logo";
import { useCopyState } from "./kit/use-copy-state";

import "./agent-prompt.css";

const TOKEN_PATTERN =
	/(version: "\d{4}-\d{2}-\d{2}"|testClocks: process\.env\.NODE_ENV === "development"|NODE_ENV=development senly trigger invoice\.paid|senly init --dry-run --no-migrate|senly init --no-migrate|senly migrate --dry-run|senly migrate|senly dev pay <attempt_id>|senly dev\b|senly doctor|GET \/api\/billing\/ready|--agent ""|--dry-run|--no-migrate|--yes|NODE_ENV=development|@senlys\/[a-z*-]+|@upstash\/redis|@solana\/kit|@solana-program\/token|senly_[a-z_]+|TEST_CLOCKS_NOT_ALLOWED_IN_PRODUCTION|UPSTASH_REDIS_REST_TOKEN|UPSTASH_REDIS_REST_URL|SENLY_EVM_LOCAL_RPC_URLS|SENLY_EVM_LOCAL_ADDRESS|SENLY_SOLANA_LOCAL_RPC_URLS|SENLY_SOLANA_LOCAL_ADDRESS|DATABASE_URL|REDIS_URL|SENLY_URL|SENLY_SECRET|createSenly|billing\.close\(\)|queueConnection|trustedIpHeaders|trustSocketAddress|migration_blocked|\/api\/billing|\/checkout\/<token>|\/portal\/<token>|~\/\.codex\/config\.toml|\.cursor\/mcp\.json|\.zed\/settings\.json|\.mcp\.json|\.env\.local|\.env\.keys\*|\.env\.\*|\.env\b|package-lock\.json|pnpm-lock\.yaml|package\.json|yarn\.lock|bun\.lock|op:\/\/|bw:\/\/|\+25470800000[124])/g;

function renderInlineTokens(text: string): ReactNode {
	const parts: ReactNode[] = [];
	let lastIndex = 0;
	for (const match of text.matchAll(TOKEN_PATTERN)) {
		const start = match.index ?? 0;
		if (start > lastIndex) parts.push(text.slice(lastIndex, start));
		const token = match[0];
		parts.push(
			<code
				key={`${start}-${token}`}
				className={
					isInlineCommand(token)
						? "agent-prompt__token inline-command"
						: "agent-prompt__token"
				}
			>
				{token}
			</code>,
		);
		lastIndex = start + token.length;
	}
	if (lastIndex < text.length) parts.push(text.slice(lastIndex));
	return parts;
}

function renderCommandTokens(command: string): ReactNode {
	const tokens = command.split(" ");
	return tokens.map((token, index) => (
		<span key={`${index}-${token}`}>
			{index > 0 ? " " : null}
			<span className="agent-prompt__cmd-token">{token}</span>
		</span>
	));
}

const AGENT_MARKS: readonly {
	id: string;
	src: string;
	background?: string;
	color?: string;
}[] = [
	{ id: "claude", src: claude, background: "#D97757", color: "#FFFFFF" },
	{ id: "copilot", src: copilot },
	{ id: "cursor", src: cursor, background: "#000000", color: "#FFFFFF" },
];

function AgentMarks({ compact = false }: { compact?: boolean }) {
	return (
		<span
			className={
				compact
					? "agent-prompt__marks agent-prompt__marks--compact"
					: "agent-prompt__marks"
			}
			aria-hidden="true"
		>
			{AGENT_MARKS.map(({ id, src, background, color }) => (
				<span
					key={id}
					style={background || color ? { background, color } : undefined}
				>
					<span style={{ maskImage: `url("${src}")` }} />
				</span>
			))}
			<span>
				<img
					src="/logos/antigravity.svg"
					width={compact ? 14 : 17}
					height={compact ? 14 : 17}
					alt=""
				/>
			</span>
		</span>
	);
}

export function EvaluationPrompt() {
	const [state, copy] = useCopyState({ persistFailure: true });
	const copied = state === "copied";

	return (
		<div className="flex w-full max-w-xl flex-col items-center gap-3">
			<div className="evaluation-prompt">
				<Button
					id="evaluation-prompt"
					disabled={state === "initializing"}
					className="min-h-11 scroll-mt-24"
					variant="outline"
					size="lg"
					title="Copy the prompt about Senly"
					onClick={() => copy(explorationPrompt)}
				>
					<AgentMarks compact />
					Ask your agent about Senly
					<span className="agent-prompt__swap" data-icon="inline-end">
						<span aria-hidden={copied}>
							<Copy aria-hidden="true" />
						</span>
						<span className="agent-prompt__success" aria-hidden={!copied}>
							<Check strokeWidth={2.5} aria-hidden="true" />
						</span>
					</span>
				</Button>
			</div>
			<span role="status" className="sr-only">
				{copied ? "Prompt copied" : ""}
			</span>
			{state === "failed" && (
				<>
					<p role="alert">
						Clipboard access failed. Select and copy the prompt below.
					</p>
					<Textarea
						aria-label="Prompt about Senly"
						readOnly
						rows={6}
						spellCheck={false}
						value={explorationPrompt}
						onFocus={(event) => event.currentTarget.select()}
					/>
				</>
			)}
		</div>
	);
}

function StepBody({ step }: { step: PromptStep }) {
	if (step.kind === "questions") {
		const [intro, ...questions] = step.lines;
		return (
			<div className="agent-prompt__step-body">
				{intro ? (
					<p className="agent-prompt__line">{renderInlineTokens(intro)}</p>
				) : null}
				<ol className="agent-prompt__questions">
					{questions.map((line) => {
						const split = line.indexOf("?");
						const ask = split === -1 ? line : line.slice(0, split + 1);
						const detail = split === -1 ? "" : line.slice(split + 1);
						return (
							<li key={line} className="agent-prompt__question">
								<span className="agent-prompt__question-ask">
									{renderInlineTokens(ask)}
								</span>
								{detail ? (
									<span className="agent-prompt__question-detail">
										{renderInlineTokens(detail)}
									</span>
								) : null}
							</li>
						);
					})}
				</ol>
			</div>
		);
	}

	if (step.kind === "commands") {
		const introLines = step.lines.slice(
			0,
			step.lines.length - promptCommandBlocks.length,
		);
		return (
			<div className="agent-prompt__step-body">
				{introLines.map((line) => (
					<p key={line} className="agent-prompt__line">
						{renderInlineTokens(line)}
					</p>
				))}
				<div className="agent-prompt__cmd-grid">
					{promptCommandBlocks.map((block) => (
						<div key={block.manager} className="agent-prompt__cmd-card">
							<div className="agent-prompt__cmd-head">
								<PackageManagerLogo manager={block.manager} />
								<span>{block.manager}</span>
							</div>
							<dl className="agent-prompt__cmd-list">
								{block.entries.map(({ label, command }) => (
									<div key={label} className="agent-prompt__cmd-row">
										<dt>{label}:</dt>
										<dd>
											<code>{renderCommandTokens(command)}</code>
										</dd>
									</div>
								))}
							</dl>
						</div>
					))}
				</div>
			</div>
		);
	}

	if (step.kind === "guides") {
		return (
			<ul className="agent-prompt__guides">
				{step.lines.map((line) => {
					const url = line.replace(/^- /, "");
					return (
						<li key={line} className="agent-prompt__guide-item">
							<span className="agent-prompt__guide-dash">- </span>
							<a
								href={url}
								target="_blank"
								rel="noreferrer"
								className="agent-prompt__guide-link"
							>
								<span>{url}</span>
								<ArrowUpRight aria-hidden="true" />
							</a>
						</li>
					);
				})}
			</ul>
		);
	}

	return (
		<div className="agent-prompt__step-body">
			{step.lines.map((line) => (
				<p key={line} className="agent-prompt__line">
					{renderInlineTokens(line)}
				</p>
			))}
		</div>
	);
}

function PromptPreview({
	steps,
	activeStepId,
	onStepVisible,
	sectionPrefix,
	scrollRef,
	jumpLockUntilRef,
}: {
	steps: PromptStep[];
	activeStepId: string;
	onStepVisible: (id: string) => void;
	sectionPrefix: string;
	scrollRef: React.RefObject<HTMLDivElement | null>;
	jumpLockUntilRef: React.RefObject<number>;
}) {
	useEffect(() => {
		const root = scrollRef.current;
		if (!root) return;
		const onScroll = () => {
			if (Date.now() < jumpLockUntilRef.current) return;
			const atBottom =
				root.scrollTop + root.clientHeight >= root.scrollHeight - 8;
			if (atBottom) {
				const last = steps[steps.length - 1]?.id ?? "";
				if (last && last !== activeStepId) onStepVisible(last);
				return;
			}
			const top = root.getBoundingClientRect().top + 72;
			let current = steps[0]?.id ?? "";
			for (const step of steps) {
				const el = root.querySelector<HTMLElement>(
					`[data-step-id="${step.id}"]`,
				);
				if (el && el.getBoundingClientRect().top <= top) current = step.id;
			}
			if (current && current !== activeStepId) onStepVisible(current);
		};
		root.addEventListener("scroll", onScroll, { passive: true });
		return () => root.removeEventListener("scroll", onScroll);
	}, [steps, activeStepId, onStepVisible, scrollRef, jumpLockUntilRef]);

	return (
		<div
			ref={scrollRef}
			className="agent-prompt__preview scrollbar-subtle"
			tabIndex={0}
			role="region"
			aria-label="Setup instructions"
		>
			{steps.map((step, index) => (
				<section
					key={step.id}
					id={`${sectionPrefix}-${step.id}`}
					data-step-id={step.id}
					className="agent-prompt__step"
				>
					<h3 className="agent-prompt__step-title">
						<span className="agent-prompt__step-number">{index + 1}.</span>{" "}
						<span>{step.title}</span>
					</h3>
					<StepBody step={step} />
				</section>
			))}
		</div>
	);
}

export function AgentPrompt() {
	const [preview, setPreview] = useState(false);
	const [state, copy, dismiss] = useCopyState({ persistFailure: true });
	const steps = useMemo(() => billingSteps(), []);
	const [activeStepId, setActiveStepId] = useState(steps[0]?.id ?? "");
	const [navFade, setNavFade] = useState<"none" | "start" | "end" | "both">(
		"none",
	);
	const [indicator, setIndicator] = useState<{
		left: number;
		width: number;
		ready: boolean;
	}>({ left: 0, width: 0, ready: false });
	const sectionPrefix = useId();
	const dialogRef = useRef<HTMLDivElement | null>(null);
	const navRef = useRef<HTMLElement | null>(null);
	const trackRef = useRef<HTMLDivElement | null>(null);
	const previewScrollRef = useRef<HTMLDivElement | null>(null);
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const jumpLockUntilRef = useRef(0);
	const copied = state === "copied";
	const failed = state === "failed";
	const open = preview || failed;
	const activeStepIndex = Math.max(
		0,
		steps.findIndex((step) => step.id === activeStepId),
	);

	useEffect(() => {
		if (!open) {
			jumpLockUntilRef.current = 0;
			setActiveStepId(steps[0]?.id ?? "");
			setIndicator((previous) => ({ ...previous, ready: false }));
			return;
		}
		jumpLockUntilRef.current = 0;
		setActiveStepId(steps[0]?.id ?? "");
		if (previewScrollRef.current) previewScrollRef.current.scrollTop = 0;
	}, [open, steps]);

	useEffect(() => {
		const nav = navRef.current;
		const track = trackRef.current;
		if (!open || failed || !nav || !track) return;
		const syncIndicator = () => {
			const activePill = track.querySelector<HTMLElement>(
				`[data-pill-id="${activeStepId}"]`,
			);
			if (!activePill) return;
			setIndicator({
				left: activePill.offsetLeft,
				width: activePill.offsetWidth,
				ready: true,
			});
		};
		const syncFade = () => {
			const canStart = nav.scrollLeft > 2;
			const canEnd = nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 2;
			setNavFade(
				canStart && canEnd
					? "both"
					: canStart
						? "start"
						: canEnd
							? "end"
							: "none",
			);
		};
		syncIndicator();
		syncFade();
		const frame = requestAnimationFrame(() => {
			syncIndicator();
			syncFade();
		});
		nav.addEventListener("scroll", syncFade, { passive: true });
		const resize = new ResizeObserver(() => {
			syncIndicator();
			syncFade();
		});
		resize.observe(nav);
		resize.observe(track);
		return () => {
			cancelAnimationFrame(frame);
			nav.removeEventListener("scroll", syncFade);
			resize.disconnect();
		};
	}, [open, failed, activeStepId]);

	useEffect(() => {
		const nav = navRef.current;
		if (!open || failed || !nav) return;
		const activePill = nav.querySelector<HTMLElement>(
			`[data-pill-id="${activeStepId}"]`,
		);
		if (!activePill) return;
		const reduced = window.matchMedia(
			"(prefers-reduced-motion: reduce)",
		).matches;
		activePill.scrollIntoView({
			inline: "center",
			block: "nearest",
			behavior: reduced ? "instant" : "smooth",
		});
	}, [open, failed, activeStepId]);

	const jumpToStep = (id: string) => {
		setActiveStepId(id);
		const root = previewScrollRef.current;
		const target = root?.querySelector<HTMLElement>(`[data-step-id="${id}"]`);
		if (!root || !target) return;
		const reduced = window.matchMedia(
			"(prefers-reduced-motion: reduce)",
		).matches;
		jumpLockUntilRef.current = Date.now() + (reduced ? 80 : 900);
		const top =
			target.getBoundingClientRect().top -
			root.getBoundingClientRect().top +
			root.scrollTop -
			16;
		root.scrollTo({
			top: Math.max(0, top),
			behavior: reduced ? "instant" : "smooth",
		});
	};

	const copyButton = (
		<div className="agent-prompt__action" data-copied={copied}>
			<Button
				size="lg"
				disabled={state === "initializing"}
				onClick={() => copy(billingPrompt())}
			>
				<span className="agent-prompt__swap">
					<span aria-hidden={copied}>
						<Copy aria-hidden="true" /> Copy prompt
					</span>
					<span className="agent-prompt__success" aria-hidden={!copied}>
						<Check className="size-5" strokeWidth={2.5} aria-hidden="true" />
						<span className="sr-only">Copied</span>
					</span>
				</span>
			</Button>
		</div>
	);

	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				setPreview(nextOpen);
				if (!nextOpen) dismiss();
			}}
		>
			<div className="agent-prompt-frame">
				<div className="agent-prompt">
					<AgentMarks />
					<div className="agent-prompt__request">
						<span className="agent-prompt__sentence">{billingRequest}</span>
						<DialogTrigger
							disabled={state === "initializing"}
							render={
								<Button
									variant="ghost"
									size="xs"
									className="agent-prompt__trigger"
								/>
							}
						>
							<span className="agent-prompt__trigger-inner">
								<span
									className="agent-prompt__mcp"
									aria-hidden="true"
									style={{ maskImage: `url("${mcp}")` }}
								/>
								<span>Preview MCP + CLI setup</span>
								<ChevronRight
									className="agent-prompt__trigger-arrow"
									aria-hidden="true"
								/>
							</span>
						</DialogTrigger>
					</div>
					{copyButton}
				</div>
				<span role="status" className="sr-only">
					{copied && !preview ? "Copied" : ""}
				</span>
			</div>
			<DialogContent
				ref={dialogRef}
				initialFocus={failed ? textareaRef : dialogRef}
				className="agent-prompt__dialog"
			>
				<DialogHeader className="agent-prompt__dialog-header">
					<div className="agent-prompt__dialog-heading">
						<AgentMarks compact />
						<div className="agent-prompt__dialog-titles">
							<DialogTitle>{billingRequest}</DialogTitle>
							<DialogDescription>
								{failed
									? "Clipboard access failed. Select and copy the prompt below."
									: "Copy these instructions into a coding agent."}
							</DialogDescription>
						</div>
					</div>
					{failed ? (
						<div role="alert" className="agent-prompt__alert">
							<AlertCircle aria-hidden="true" />
							<span>
								Automatic clipboard copy is unavailable in this browser context.
							</span>
						</div>
					) : (
						<div className="agent-prompt__nav-shell" data-fade={navFade}>
							<nav
								ref={navRef}
								className="agent-prompt__nav scrollbar-none"
								aria-label="Prompt sections"
								onKeyDown={(event) => {
									if (
										event.key !== "ArrowRight" &&
										event.key !== "ArrowLeft" &&
										event.key !== "Home" &&
										event.key !== "End"
									) {
										return;
									}
									event.preventDefault();
									const nextIndex =
										event.key === "Home"
											? 0
											: event.key === "End"
												? steps.length - 1
												: event.key === "ArrowRight"
													? (activeStepIndex + 1) % steps.length
													: (activeStepIndex - 1 + steps.length) % steps.length;
									const nextStep = steps[nextIndex];
									if (!nextStep) return;
									jumpToStep(nextStep.id);
									trackRef.current
										?.querySelector<HTMLButtonElement>(
											`[data-pill-id="${nextStep.id}"]`,
										)
										?.focus();
								}}
							>
								<div ref={trackRef} className="agent-prompt__nav-track">
									<span
										aria-hidden="true"
										className="agent-prompt__nav-indicator"
										data-ready={indicator.ready}
										style={{
											width: `${indicator.width}px`,
											transform: `translateX(${indicator.left}px)`,
										}}
									/>
									{steps.map((step, index) => (
										<button
											key={step.id}
											type="button"
											data-pill-id={step.id}
											className="agent-prompt__nav-pill"
											data-active={activeStepId === step.id}
											aria-current={
												activeStepId === step.id ? "step" : undefined
											}
											onClick={() => jumpToStep(step.id)}
										>
											<span className="agent-prompt__nav-index">
												{index + 1}
											</span>
											<span>{step.shortLabel}</span>
										</button>
									))}
								</div>
							</nav>
						</div>
					)}
					{!failed ? (
						<span
							aria-hidden="true"
							className="agent-prompt__progress"
							style={{
								transform: `scaleX(${(activeStepIndex + 1) / steps.length})`,
							}}
						/>
					) : null}
				</DialogHeader>
				{failed ? (
					<Textarea
						ref={textareaRef}
						aria-label="Billing prompt"
						className="agent-prompt__fallback scrollbar-subtle"
						readOnly
						rows={12}
						spellCheck={false}
						value={billingPrompt()}
						onFocus={(event) => event.currentTarget.select()}
					/>
				) : (
					<PromptPreview
						steps={steps}
						activeStepId={activeStepId}
						onStepVisible={setActiveStepId}
						sectionPrefix={sectionPrefix}
						scrollRef={previewScrollRef}
						jumpLockUntilRef={jumpLockUntilRef}
					/>
				)}
				<DialogFooter className="agent-prompt__dialog-footer">
					<span className="agent-prompt__meta">
						{steps.length} steps · Local simulator · Zero secrets
					</span>
					<span role="status" className="sr-only">
						{copied ? "Copied" : ""}
					</span>
					<div className="agent-prompt__footer-actions">
						{failed ? (
							<Button
								variant="outline"
								size="lg"
								onClick={() => {
									textareaRef.current?.focus();
									textareaRef.current?.select();
								}}
							>
								Select all
							</Button>
						) : null}
						{copyButton}
					</div>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
