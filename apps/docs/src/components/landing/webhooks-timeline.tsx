"use client";

import NumberFlow from "@number-flow/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useReducer, useRef, useState } from "react";

import { Frame, cn, usePlayback } from "@/components/landing/kit/client";

type Status = "pending" | "ok" | "failed" | "replaying";

interface Delivery {
	id: number;
	event: string;
	status: Status;
	replayed: boolean;
	ms: number;
	age: number;
	at: number | null;
}

type Step =
	| { kind: "arrive"; event: string; wait: number }
	| { kind: "land"; code: 200 | 500; wait: number }
	| { kind: "replay"; wait: number }
	| { kind: "recover"; wait: number };

const SCRIPT: Step[] = [
	{ kind: "arrive", event: "checkout_session.completed", wait: 650 },
	{ kind: "land", code: 200, wait: 1350 },
	{ kind: "arrive", event: "subscription.updated", wait: 650 },
	{ kind: "land", code: 500, wait: 1500 },
	{ kind: "replay", wait: 750 },
	{ kind: "recover", wait: 1700 },
	{ kind: "arrive", event: "invoice.paid", wait: 650 },
	{ kind: "land", code: 200, wait: 1350 },
	{ kind: "arrive", event: "invoice.payment_failed", wait: 650 },
	{ kind: "land", code: 200, wait: 1350 },
];

const LATENCIES = [84, 112, 67, 95, 143, 78, 121];
const MAX_ROWS = 5;
const ROW_HEIGHT = 64;
const VISIBLE_ROWS = 4;

interface State {
	rows: Delivery[];
	step: number;
	nextId: number;
	delivered: number;
	replayed: number;
}

const INITIAL: State = {
	rows: [
		row(-1, "invoice.payment_failed", 0),
		row(-2, "invoice.paid", 3),
		{ ...row(-3, "subscription.updated", 6), replayed: true },
		row(-4, "checkout_session.completed", 9),
	],
	step: 0,
	nextId: 1,
	delivered: 1284,
	replayed: 1,
};

function row(id: number, event: string, age: number): Delivery {
	return {
		id,
		event,
		status: "ok",
		replayed: false,
		ms: LATENCIES[Math.abs(id) % LATENCIES.length]!,
		age,
		at: null,
	};
}

type Action = { type: "advance"; now: number } | { type: "start"; now: number };

function patchNewest(rows: Delivery[], patch: Partial<Delivery>): Delivery[] {
	const [newest, ...rest] = rows;
	return newest ? [{ ...newest, ...patch }, ...rest] : rows;
}

function reducer(state: State, action: Action): State {
	if (action.type === "start") {
		return {
			...state,
			rows: state.rows.map((item) =>
				item.at === null ? { ...item, at: action.now - item.age * 1000 } : item,
			),
		};
	}
	const step = SCRIPT[state.step]!;
	const next = { ...state, step: (state.step + 1) % SCRIPT.length };
	switch (step.kind) {
		case "arrive":
			return {
				...next,
				nextId: state.nextId + 1,
				rows: [
					{
						id: state.nextId,
						event: step.event,
						status: "pending" as const,
						replayed: false,
						ms: LATENCIES[state.nextId % LATENCIES.length]!,
						age: 0,
						at: action.now,
					},
					...state.rows,
				].slice(0, MAX_ROWS),
			};
		case "land":
			return {
				...next,
				delivered: state.delivered + (step.code === 200 ? 1 : 0),
				rows: patchNewest(state.rows, {
					status: step.code === 200 ? "ok" : "failed",
				}),
			};
		case "replay":
			return {
				...next,
				rows: patchNewest(state.rows, { status: "replaying" }),
			};
		case "recover":
			return {
				...next,
				delivered: state.delivered + 1,
				replayed: state.replayed + 1,
				rows: patchNewest(state.rows, { status: "ok", replayed: true }),
			};
	}
}

function since(item: Delivery, now: number | null): string {
	const seconds =
		item.at !== null && now !== null
			? Math.max(0, Math.floor((now - item.at) / 1000))
			: item.age;
	if (seconds < 3) return "just now";
	if (seconds < 60) return `${seconds}s ago`;
	return `${Math.floor(seconds / 60)}m ago`;
}

export function WebhooksTimeline() {
	const ref = useRef<HTMLDivElement>(null);
	const { active, reduced } = usePlayback(ref);
	const [state, dispatch] = useReducer(reducer, INITIAL);
	const [now, setNow] = useState<number | null>(null);
	const live = active && !reduced;

	useEffect(() => {
		if (!live) return;
		dispatch({ type: "start", now: Date.now() });
		setNow(Date.now());
		const clock = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(clock);
	}, [live]);

	useEffect(() => {
		if (!live) return;
		const timer = window.setTimeout(
			() => dispatch({ type: "advance", now: Date.now() }),
			state.step === 0 && state.nextId === 1
				? 400
				: SCRIPT[(state.step + SCRIPT.length - 1) % SCRIPT.length]!.wait,
		);
		return () => window.clearTimeout(timer);
	}, [live, state.step, state.nextId]);

	const view = reduced ? INITIAL : state;

	return (
		<div
			ref={ref}
			role="img"
			aria-label="Webhook deliveries to https://acme.dev/api/webhooks. Events land with status 200; one lands 500, is replayed and lands 200."
			className="relative"
		>
			<Frame
				title="Deliveries"
				className="relative shadow-[0_32px_80px_-40px_rgb(0_0_0/0.7),inset_0_1px_0_rgb(255_255_255/0.05)] before:pointer-events-none before:absolute before:inset-x-10 before:top-0 before:h-px before:bg-gradient-to-r before:from-transparent before:via-brand/60 before:to-transparent"
			>
				<div aria-hidden="true">
					<div className="flex h-11 items-center gap-2 border-b border-fd-border px-3 sm:px-4">
						<span className="rounded-md border border-fd-border bg-fd-muted px-1.5 py-0.5 font-mono text-[11px] font-semibold tracking-wide text-fd-foreground">
							POST
						</span>
						<span className="min-w-0 truncate font-mono text-xs text-fd-muted-foreground sm:text-[13px]">
							https://acme.dev/api/webhooks
						</span>
						<span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-fd-muted-foreground">
							<span className="relative flex size-2">
								{live ? (
									<motion.span
										className="absolute inset-0 rounded-full bg-[var(--senly-color-success-subtle-foreground)]"
										animate={{ scale: [1, 2.4], opacity: [0.6, 0] }}
										transition={{
											duration: 1.6,
											repeat: Infinity,
											ease: "easeOut",
										}}
									/>
								) : null}
								<span className="relative size-2 rounded-full bg-[var(--senly-color-success-subtle-foreground)]" />
							</span>
							<span className="hidden sm:inline">Live</span>
						</span>
					</div>
					<div
						className="relative overflow-hidden [mask-image:linear-gradient(to_bottom,black_78%,transparent)]"
						style={{ height: ROW_HEIGHT * VISIBLE_ROWS + 8 }}
					>
						<span className="absolute top-0 bottom-0 left-[23px] w-px bg-fd-border sm:left-[27px]" />
						<ul className="relative pt-1">
							<AnimatePresence initial={false} mode="popLayout">
								{view.rows.map((item) => (
									<DeliveryRow
										key={item.id}
										item={item}
										label={since(item, now)}
										live={live}
									/>
								))}
							</AnimatePresence>
						</ul>
					</div>
					<div className="flex h-11 items-center gap-4 border-t border-fd-border px-3 text-xs text-fd-muted-foreground sm:px-4">
						<span className="flex items-baseline gap-1.5">
							<NumberFlow
								value={view.delivered}
								locales="en-US"
								className="font-medium tabular-nums text-fd-foreground"
							/>
							delivered
						</span>
						<span className="flex items-baseline gap-1.5">
							<NumberFlow
								value={view.replayed}
								locales="en-US"
								className="font-medium tabular-nums text-fd-foreground"
							/>
							replayed
						</span>
						<span className="ml-auto flex items-center gap-1.5">
							<ShieldIcon />
							All signed
						</span>
					</div>
				</div>
			</Frame>
		</div>
	);
}

function DeliveryRow({
	item,
	label,
	live,
}: {
	item: Delivery;
	label: string;
	live: boolean;
}) {
	const failed = item.status === "failed";
	const busy = item.status === "pending" || item.status === "replaying";
	return (
		<motion.li
			layout="position"
			initial={{ opacity: 0, y: -16 }}
			animate={{ opacity: 1, y: 0 }}
			exit={{ opacity: 0 }}
			transition={{ type: "spring", stiffness: 420, damping: 34, mass: 0.8 }}
			className="relative flex items-center gap-2.5 px-3 sm:gap-3 sm:px-4"
			style={{ height: ROW_HEIGHT }}
		>
			<motion.span
				className="pointer-events-none absolute inset-x-2 inset-y-1 rounded-lg"
				initial={false}
				animate={{
					opacity: failed || item.status === "replaying" ? 1 : busy ? 0.7 : 0,
					backgroundColor: failed
						? "rgb(199 55 61 / 0.1)"
						: "rgb(255 88 0 / 0.07)",
				}}
				transition={{ duration: 0.3 }}
			/>
			<Node status={item.status} live={live} />
			<div className="relative min-w-0 flex-1">
				<p className="truncate font-mono text-xs font-medium text-fd-foreground sm:text-[13px]">
					{item.event}
				</p>
				<div className="mt-1 flex h-5 items-center gap-1.5 text-xs whitespace-nowrap text-fd-muted-foreground">
					<span className="tabular-nums">{label}</span>
					<span aria-hidden="true">·</span>
					<Detail item={item} live={live} />
				</div>
			</div>
			<StatusChip status={item.status} />
		</motion.li>
	);
}

function Detail({ item, live }: { item: Delivery; live: boolean }) {
	if (item.status === "failed") {
		return (
			<span className="relative inline-flex items-center">
				{live ? (
					<motion.span
						className="absolute inset-0 rounded-full border border-brand"
						animate={{ scale: [1, 1.35], opacity: [0.7, 0] }}
						transition={{ duration: 1, repeat: Infinity, ease: "easeOut" }}
					/>
				) : null}
				<span className="relative inline-flex items-center gap-1 rounded-full border border-brand/70 bg-brand/10 px-2 py-px font-medium text-brand-text">
					<ReplayIcon />
					Replay
				</span>
			</span>
		);
	}
	if (item.status === "replaying") {
		return (
			<motion.span
				initial={{ scale: 0.92 }}
				animate={{ scale: 1 }}
				className="inline-flex items-center gap-1 rounded-full border border-brand/50 px-2 py-px font-medium text-brand-text"
			>
				<ReplayIcon spinning={live} />
				Replaying
			</motion.span>
		);
	}
	if (item.status === "pending") return <span>Sending</span>;
	return (
		<span className="tabular-nums">
			{item.replayed ? (
				<span className="inline-flex items-center gap-1 text-fd-foreground">
					<ReplayIcon />
					Replayed<span className="hidden sm:inline"> · attempt 2</span>
				</span>
			) : (
				`${item.ms} ms · signed`
			)}
		</span>
	);
}

function Node({ status, live }: { status: Status; live: boolean }) {
	const busy = status === "pending" || status === "replaying";
	return (
		<span
			className={cn(
				"relative grid size-6 shrink-0 place-items-center rounded-full border bg-fd-card transition-colors duration-300",
				status === "ok" &&
					"border-[var(--senly-color-success)] text-[var(--senly-color-success-subtle-foreground)]",
				status === "failed" &&
					"border-[var(--senly-color-destructive)] text-[var(--senly-color-destructive-subtle-foreground)]",
				busy && "border-fd-border text-brand",
			)}
		>
			{busy ? (
				<motion.svg
					viewBox="0 0 24 24"
					className="absolute -inset-px size-[calc(100%+2px)]"
					animate={live ? { rotate: 360 } : { rotate: 0 }}
					transition={
						live
							? { duration: 0.9, repeat: Infinity, ease: "linear" }
							: { duration: 0 }
					}
				>
					<circle
						cx="12"
						cy="12"
						r="11.5"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.5"
						strokeDasharray="18 60"
						strokeLinecap="round"
					/>
				</motion.svg>
			) : null}
			<svg
				viewBox="0 0 16 16"
				className="size-3"
				fill="none"
				stroke="currentColor"
				strokeWidth="2"
				strokeLinecap="round"
				strokeLinejoin="round"
			>
				{status === "ok" ? <path d="M3.5 8.5l3 3 6-7" /> : null}
				{status === "failed" ? <path d="M8 4v5M8 12h.01" /> : null}
				{busy ? (
					<circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none" />
				) : null}
			</svg>
		</span>
	);
}

function StatusChip({ status }: { status: Status }) {
	const busy = status === "pending" || status === "replaying";
	return (
		<span className="relative grid h-6 w-[52px] shrink-0 overflow-hidden sm:w-[58px]">
			<AnimatePresence initial={false} mode="popLayout">
				<motion.span
					key={busy ? "busy" : status}
					initial={{ opacity: 0, y: 10 }}
					animate={{ opacity: 1, y: 0 }}
					exit={{ opacity: 0, y: -10, transition: { duration: 0.15 } }}
					transition={{ type: "spring", stiffness: 500, damping: 32 }}
					className={cn(
						"col-start-1 row-start-1 inline-flex items-center justify-center gap-1 rounded-md border font-mono text-xs font-semibold tabular-nums",
						status === "ok" &&
							"border-transparent bg-[var(--senly-color-success-subtle)] text-[var(--senly-color-success-subtle-foreground)]",
						status === "failed" &&
							"border-transparent bg-[var(--senly-color-destructive-subtle)] text-[var(--senly-color-destructive-subtle-foreground)]",
						busy && "border-fd-border text-fd-muted-foreground",
					)}
				>
					{status === "ok" ? (
						<>
							200
							<svg
								viewBox="0 0 16 16"
								className="size-3"
								fill="none"
								stroke="currentColor"
								strokeWidth="2.25"
								strokeLinecap="round"
								strokeLinejoin="round"
							>
								<path d="M3.5 8.5l3 3 6-7" />
							</svg>
						</>
					) : status === "failed" ? (
						"500"
					) : (
						"···"
					)}
				</motion.span>
			</AnimatePresence>
		</span>
	);
}

function ReplayIcon({ spinning = false }: { spinning?: boolean }) {
	return (
		<motion.svg
			viewBox="0 0 16 16"
			className="size-3"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.75"
			strokeLinecap="round"
			strokeLinejoin="round"
			animate={spinning ? { rotate: -360 } : { rotate: 0 }}
			transition={
				spinning
					? { duration: 0.8, repeat: Infinity, ease: "linear" }
					: { duration: 0 }
			}
		>
			<path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9" />
			<path d="M2.5 2.5v3h3" />
		</motion.svg>
	);
}

function ShieldIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			className="size-3.5"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M8 1.75l5 2v4c0 3-2.2 5.3-5 6.5-2.8-1.2-5-3.5-5-6.5v-4l5-2z" />
			<path d="M5.75 8l1.6 1.6L10.5 6.5" />
		</svg>
	);
}
