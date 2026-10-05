"use client";

import { AnimatedNumber } from "@senly/react";
import {
	useEffect,
	useId,
	useReducer,
	useRef,
	useState,
	type KeyboardEvent,
} from "react";

import { usePrefersReducedMotion } from "../../kit/use-playback";
import { cssVars, KES, KES_CENTS, LOCALE } from "./scene-kit";

type Step = {
	tool: string;
	result: string;
	input: number;
	output: number;
	purchase?: number;
};

type Script = {
	id: string;
	chip: string;
	prompt: string;
	steps: readonly Step[];
	answer: string;
	declinedAnswer?: string;
};

const SCRIPTS: readonly Script[] = [
	{
		id: "churn",
		chip: "Churn",
		prompt: "Summarise Q3 churn by plan",
		steps: [
			{ tool: "search_docs", result: "4 docs", input: 820, output: 110 },
			{ tool: "read_invoice", result: "INV-0042", input: 960, output: 140 },
			{ tool: "query_usage", result: "48,210 calls", input: 1100, output: 180 },
			{
				tool: "buy_dataset",
				result: "Cohort Q3",
				input: 240,
				output: 100,
				purchase: 1200,
			},
		],
		answer:
			"Pro churn fell 2.1 points in Q3 while Starter rose on yearly plans. The cohort dataset is attached.",
		declinedAnswer:
			"Pro churn fell 2.1 points in Q3 while Starter rose on yearly plans. No dataset was bought.",
	},
	{
		id: "usage",
		chip: "Usage",
		prompt: "Why did API usage spike this week?",
		steps: [
			{ tool: "query_usage", result: "48,210 calls", input: 680, output: 90 },
			{ tool: "search_docs", result: "2 docs", input: 740, output: 120 },
			{ tool: "read_invoice", result: "INV-0051", input: 900, output: 150 },
			{ tool: "query_usage", result: "Oct 7 peak", input: 520, output: 210 },
		],
		answer:
			"Search calls doubled on Oct 7 after the new release. The next invoice adds KES 2,411 in usage.",
	},
	{
		id: "dataset",
		chip: "Datasets",
		prompt: "Find a pricing benchmark dataset",
		steps: [
			{ tool: "search_docs", result: "6 docs", input: 640, output: 100 },
			{ tool: "search_docs", result: "3 vendors", input: 880, output: 160 },
			{ tool: "read_invoice", result: "INV-0049", input: 720, output: 120 },
			{
				tool: "buy_dataset",
				result: "Benchmarks",
				input: 260,
				output: 90,
				purchase: 900,
			},
		],
		answer:
			"Bought the 2026 pricing benchmarks. Mid-market plans sit 18% above yours.",
		declinedAnswer: "Found three benchmark datasets. None was bought.",
	},
];

const MODELS = [
	{
		id: "fast",
		name: "Fast",
		hint: "Quickest replies",
		input: 0.2,
		output: 0.8,
	},
	{
		id: "balanced",
		name: "Balanced",
		hint: "Everyday work",
		input: 0.4,
		output: 1.6,
	},
	{
		id: "deep",
		name: "Deep",
		hint: "Hardest questions",
		input: 1.2,
		output: 4.8,
	},
] as const;

type Model = (typeof MODELS)[number];
const LIMIT = 5000;
const STEP_MS = 750;
const AUTO_APPROVE_MS = 1500;
const ANSWER_MS = 500;

type Decision = "approved" | "declined" | null;

type Run = {
	script: number;
	phase: "idle" | "running" | "approval" | "answer" | "done";
	shown: number;
	decision: Decision;
};

type Action =
	| { type: "start"; script: number }
	| { type: "finish"; script: number }
	| { type: "reset" }
	| { type: "tick" }
	| { type: "decide"; decision: Exclude<Decision, null> }
	| { type: "answer" };

function finished(script: number): Run {
	const steps = SCRIPTS[script]!.steps;
	return {
		script,
		phase: "done",
		shown: steps.length,
		decision: steps.some((step) => step.purchase) ? "approved" : null,
	};
}

function reduce(run: Run, action: Action): Run {
	switch (action.type) {
		case "start":
			return {
				script: action.script,
				phase: "running",
				shown: 0,
				decision: null,
			};
		case "finish":
			return finished(action.script);
		case "reset":
			return { ...run, phase: "idle", shown: 0, decision: null };
		case "tick": {
			if (run.phase !== "running") return run;
			const steps = SCRIPTS[run.script]!.steps;
			if (run.shown >= steps.length) return { ...run, phase: "answer" };
			const shown = run.shown + 1;
			return {
				...run,
				shown,
				phase: steps[shown - 1]!.purchase ? "approval" : "running",
			};
		}
		case "decide":
			return run.phase === "approval"
				? { ...run, decision: action.decision, phase: "running" }
				: run;
		case "answer":
			return run.phase === "answer" ? { ...run, phase: "done" } : run;
	}
}

function scriptFor(text: string) {
	const value = text.toLowerCase();
	if (/usage|api|spike|calls/.test(value)) return 1;
	if (/dataset|benchmark|buy|price|pricing/.test(value)) return 2;
	return 0;
}

/** Token cost in KES: model prices are per 1,000 input and output tokens. */
function costOf(step: Pick<Step, "input" | "output">, model: Model) {
	return (
		(step.input / 1000) * model.input + (step.output / 1000) * model.output
	);
}

function ChevronIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			width="12"
			height="12"
			fill="none"
			aria-hidden="true"
		>
			<path
				d="m4.5 6.5 3.5 3.5 3.5-3.5"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

/** A select-like trigger whose popover lists the models as a keyboard listbox. */
function ModelPicker({
	model,
	onChange,
}: {
	model: Model;
	onChange: (model: Model) => void;
}) {
	const listId = useId();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const listRef = useRef<HTMLUListElement>(null);
	const [open, setOpen] = useState(false);
	const [highlight, setHighlight] = useState(0);

	useEffect(() => {
		if (!open) return;
		listRef.current?.focus();
		const close = (event: PointerEvent) => {
			const target = event.target;
			if (!(target instanceof Node)) return;
			if (
				!listRef.current?.contains(target) &&
				!triggerRef.current?.contains(target)
			) {
				setOpen(false);
			}
		};
		document.addEventListener("pointerdown", close);
		return () => document.removeEventListener("pointerdown", close);
	}, [open]);

	const show = () => {
		setHighlight(MODELS.findIndex((item) => item.id === model.id));
		setOpen(true);
	};

	const choose = (index: number) => {
		onChange(MODELS[index]!);
		setOpen(false);
		triggerRef.current?.focus();
	};

	const onListKey = (event: KeyboardEvent<HTMLUListElement>) => {
		const last = MODELS.length - 1;
		switch (event.key) {
			case "ArrowDown":
				event.preventDefault();
				setHighlight(Math.min(highlight + 1, last));
				break;
			case "ArrowUp":
				event.preventDefault();
				setHighlight(Math.max(highlight - 1, 0));
				break;
			case "Home":
				event.preventDefault();
				setHighlight(0);
				break;
			case "End":
				event.preventDefault();
				setHighlight(last);
				break;
			case "Enter":
			case " ":
				event.preventDefault();
				choose(highlight);
				break;
			case "Escape":
				event.preventDefault();
				setOpen(false);
				triggerRef.current?.focus();
				break;
			case "Tab":
				setOpen(false);
				break;
		}
	};

	return (
		<span className="billing-scene__picker">
			<button
				ref={triggerRef}
				type="button"
				className="billing-scene__picker-trigger"
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-controls={listId}
				aria-label={`Model: ${model.name}`}
				onClick={() => (open ? setOpen(false) : show())}
				onKeyDown={(event) => {
					if (event.key === "ArrowDown" || event.key === "ArrowUp") {
						event.preventDefault();
						show();
					}
				}}
			>
				{model.name}
				<ChevronIcon />
			</button>
			<ul
				ref={listRef}
				id={listId}
				role="listbox"
				aria-label="Model"
				tabIndex={-1}
				className="billing-scene__picker-list"
				data-open={open ? "" : undefined}
				aria-activedescendant={
					open ? `${listId}-${MODELS[highlight]!.id}` : undefined
				}
				onKeyDown={onListKey}
				inert={!open}
			>
				{MODELS.map((item, index) => (
					<li
						key={item.id}
						id={`${listId}-${item.id}`}
						role="option"
						aria-selected={item.id === model.id}
						className="billing-scene__picker-option"
						data-highlighted={index === highlight ? "" : undefined}
						onPointerEnter={() => setHighlight(index)}
						onClick={() => choose(index)}
					>
						<span className="billing-scene__stack">
							<span className="billing-scene__strong">{item.name}</span>
							<span className="billing-scene__muted billing-scene__small">
								{item.hint}
							</span>
						</span>
						<span className="billing-scene__mono billing-scene__muted">
							{item.input.toFixed(2)} / {item.output.toFixed(2)}
						</span>
					</li>
				))}
				<li role="presentation" className="billing-scene__picker-note">
					KES per 1K tokens, in / out
				</li>
			</ul>
		</span>
	);
}

function ResetIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			width="14"
			height="14"
			fill="none"
			aria-hidden="true"
		>
			<path
				d="M2.75 8a5.25 5.25 0 1 0 1.6-3.77M2.75 2.75v2.5h2.5"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

/** An interactive agent run: each tool call is billed by its tokens and a purchase waits for approval. */
export function AgentsScene({ active }: { active: boolean }) {
	const reduced = usePrefersReducedMotion();
	const inputId = useId();
	const [run, dispatch] = useReducer(reduce, 0, finished);
	const [touched, setTouched] = useState(false);
	const [draft, setDraft] = useState(SCRIPTS[0]!.prompt);
	const [prompt, setPrompt] = useState(SCRIPTS[0]!.prompt);
	const [trace, setTrace] = useState<number | null>(null);
	const [model, setModel] = useState<Model>(MODELS[1]);
	const autoplay = active && !touched && !reduced;

	useEffect(() => {
		if (autoplay) dispatch({ type: "start", script: 0 });
	}, [autoplay]);

	useEffect(() => {
		if (run.phase === "running") {
			const timer = window.setTimeout(
				() => dispatch({ type: "tick" }),
				reduced ? 0 : STEP_MS,
			);
			return () => window.clearTimeout(timer);
		}
		if (run.phase === "answer") {
			const timer = window.setTimeout(
				() => dispatch({ type: "answer" }),
				reduced ? 0 : ANSWER_MS,
			);
			return () => window.clearTimeout(timer);
		}
		if (run.phase === "approval" && autoplay) {
			const timer = window.setTimeout(
				() => dispatch({ type: "decide", decision: "approved" }),
				AUTO_APPROVE_MS,
			);
			return () => window.clearTimeout(timer);
		}
	}, [autoplay, reduced, run.phase, run.shown]);

	const script = SCRIPTS[run.script]!;
	const steps = script.steps.slice(0, run.shown);
	const totals = steps.reduce(
		(sum, step) => ({
			input: sum.input + step.input,
			output: sum.output + step.output,
		}),
		{ input: 0, output: 0 },
	);
	const cost = costOf(totals, model);
	const purchase = script.steps.find((step) => step.purchase)?.purchase ?? 0;
	const spent = run.decision === "approved" ? purchase : 0;
	const answer =
		run.decision === "declined"
			? (script.declinedAnswer ?? script.answer)
			: script.answer;

	const status =
		run.phase === "idle"
			? { label: "Idle", tone: "neutral" }
			: run.phase === "done"
				? { label: "Done", tone: "success" }
				: run.phase === "approval"
					? { label: "Waiting", tone: "warning" }
					: { label: "Running", tone: "brand" };

	const start = (text: string) => {
		setTouched(true);
		setPrompt(text);
		dispatch(
			reduced
				? { type: "finish", script: scriptFor(text) }
				: { type: "start", script: scriptFor(text) },
		);
	};

	const traceProps = (index: number) => ({
		"data-trace": trace === index ? "" : undefined,
		onMouseEnter: () => setTrace(index),
		onMouseLeave: () => setTrace(null),
		onFocus: () => setTrace(index),
		onBlur: () => setTrace(null),
		tabIndex: 0,
	});

	return (
		<div className="billing-scene" data-scene="agents">
			<div className="billing-scene__card billing-scene__agent">
				<div className="billing-scene__agent-head">
					<span className="billing-scene__group">
						<span className="billing-scene__strong">Agent run</span>
						<span className="billing-scene__tag">Research assistant</span>
					</span>
					<span
						className="billing-scene__group billing-scene__small"
						role="status"
					>
						<span className="billing-scene__muted">{status.label}</span>
						<span
							className="billing-scene__status-dot"
							data-tone={status.tone}
						/>
					</span>
				</div>

				<div className="billing-scene__agent-body">
					<div className="billing-scene__agent-pane">
						<form
							className="billing-scene__composer"
							onSubmit={(event) => {
								event.preventDefault();
								if (draft.trim()) start(draft.trim());
							}}
						>
							<label htmlFor={inputId} className="billing-scene__sr-only">
								Ask the agent
							</label>
							<input
								id={inputId}
								className="billing-scene__input"
								value={draft}
								onChange={(event) => {
									setTouched(true);
									setDraft(event.target.value);
								}}
							/>
							<span className="billing-scene__composer-bar">
								<ModelPicker
									model={model}
									onChange={(next) => {
										setTouched(true);
										setModel(next);
									}}
								/>
								<button
									type="submit"
									className="billing-scene__button"
									data-primary=""
								>
									Send
								</button>
							</span>
						</form>
						<div className="billing-scene__chips">
							{SCRIPTS.map((item) => (
								<button
									key={item.id}
									type="button"
									className="billing-scene__chip"
									aria-pressed={draft === item.prompt}
									onClick={() => {
										setTouched(true);
										setDraft(item.prompt);
									}}
								>
									{item.chip}
								</button>
							))}
						</div>
						{run.phase === "idle" ? (
							<p className="billing-scene__muted billing-scene__small">
								Pick a question and press Send.
							</p>
						) : (
							<>
								<p className="billing-scene__prompt billing-scene__small">
									{prompt}
								</p>
								<ol className="billing-scene__calls">
									{steps.map((step, index) => (
										<li
											key={`${run.script}-${index}`}
											className="billing-scene__call billing-scene__enter"
											{...traceProps(index)}
										>
											<span className="billing-scene__mono">{step.tool}</span>
											<span className="billing-scene__muted billing-scene__small">
												{step.purchase && run.decision === "declined"
													? "Skipped"
													: step.result}
											</span>
										</li>
									))}
								</ol>
								{run.phase === "done" ? (
									<p className="billing-scene__answer">
										{answer.split(" ").map((word, index) => (
											<span key={index} style={cssVars({ "--i": index })}>
												{index === 0 ? word : ` ${word}`}
											</span>
										))}
									</p>
								) : null}
							</>
						)}
					</div>

					<div className="billing-scene__agent-pane" data-side="billing">
						<span className="billing-scene__eyebrow">
							Billing as it happens
						</span>
						<ol className="billing-scene__calls">
							{steps.map((step, index) => (
								<li
									key={`${run.script}-${index}`}
									className="billing-scene__bill billing-scene__enter"
									{...traceProps(index)}
								>
									<span className="billing-scene__row">
										<span className="billing-scene__mono">{step.tool}</span>
										{step.purchase ? (
											<span
												className="billing-scene__pill"
												data-tone={
													run.decision === "approved"
														? "success"
														: run.decision === "declined"
															? "danger"
															: "warning"
												}
											>
												{run.decision === "approved"
													? "Approved"
													: run.decision === "declined"
														? "Declined"
														: "Needs approval"}
											</span>
										) : (
											<span className="billing-scene__small">
												<AnimatedNumber
													value={costOf(step, model)}
													format={KES_CENTS}
													locales={LOCALE}
												/>
											</span>
										)}
									</span>
									{step.purchase && run.decision === null ? (
										<span
											className="billing-scene__row"
											style={{ justifyContent: "flex-end" }}
										>
											<button
												type="button"
												className="billing-scene__button"
												onClick={() => {
													setTouched(true);
													dispatch({ type: "decide", decision: "declined" });
												}}
											>
												Decline
											</button>
											<button
												type="button"
												className="billing-scene__button"
												data-primary=""
												onClick={() => {
													setTouched(true);
													dispatch({ type: "decide", decision: "approved" });
												}}
											>
												Approve
											</button>
										</span>
									) : (
										<span className="billing-scene__muted billing-scene__small">
											{step.purchase
												? `KES ${step.purchase.toLocaleString(LOCALE)} ${run.decision === "approved" ? "purchase" : "not charged"}`
												: `${step.input.toLocaleString(LOCALE)} in · ${step.output.toLocaleString(LOCALE)} out`}
										</span>
									)}
								</li>
							))}
						</ol>
						<div className="billing-scene__totals">
							<span className="billing-scene__row billing-scene__small">
								<span className="billing-scene__muted">Input tokens</span>
								<AnimatedNumber value={totals.input} locales={LOCALE} />
							</span>
							<span className="billing-scene__row billing-scene__small">
								<span className="billing-scene__muted">Output tokens</span>
								<AnimatedNumber value={totals.output} locales={LOCALE} />
							</span>
							<span className="billing-scene__row billing-scene__small">
								<span className="billing-scene__muted">Token cost</span>
								<span className="billing-scene__strong">
									<AnimatedNumber
										value={cost}
										format={KES_CENTS}
										locales={LOCALE}
									/>
								</span>
							</span>
							<span className="billing-scene__row billing-scene__small">
								<span className="billing-scene__muted">Purchase limit</span>
								<span>
									<AnimatedNumber value={spent} format={KES} locales={LOCALE} />
									<span className="billing-scene__muted">
										{" "}
										of <AnimatedNumber value={LIMIT} locales={LOCALE} />
									</span>
								</span>
							</span>
							<span
								className="billing-scene__gauge"
								data-approved={spent > 0 ? "" : undefined}
								style={cssVars({ "--fill": spent / LIMIT })}
							>
								<span />
							</span>
						</div>
					</div>
				</div>

				<div className="billing-scene__agent-foot">
					<span className="billing-scene__muted billing-scene__small">
						<span className="billing-scene__wide">
							<AnimatedNumber value={run.shown} /> steps ·{" "}
						</span>
						<AnimatedNumber
							value={totals.input + totals.output}
							locales={LOCALE}
						/>{" "}
						tokens ·{" "}
						<AnimatedNumber value={cost} format={KES_CENTS} locales={LOCALE} />
					</span>
					<span className="billing-scene__group">
						<button
							type="button"
							className="billing-scene__icon-button"
							aria-label="Reset run"
							onClick={() => {
								setTouched(true);
								dispatch({ type: "reset" });
							}}
						>
							<ResetIcon />
						</button>
						<button
							type="button"
							className="billing-scene__button"
							data-dark=""
							onClick={() => start(prompt)}
						>
							Re-run
						</button>
					</span>
				</div>
			</div>
		</div>
	);
}
