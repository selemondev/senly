"use client";

import { AnimatedNumber } from "@senly/react";
import { FastForwardIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { usePrefersReducedMotion } from "../../kit/use-playback";
import { cssVars, KES, LOCALE, type SceneProps } from "./scene-kit";

import "./subscriptions.css";

/** KES 2,500 a month; the price's unit_amount is 250_000 minor units. */
const PRICE = 2_500;

const MONTHS = ["Aug", "Sep", "Oct", "Nov", "Dec", "Jan"] as const;
/** Days from Aug 1 to the 1st of each month, so a period boundary is a whole day. */
const STARTS = [0, 31, 61, 92, 122, 153] as const;
const PERIODS = 5;
const INVOICE_IDS = [
	"INV-4A7C2E91",
	"INV-0F081716",
	"INV-7B31D0C4",
	"INV-C25E9A38",
	"INV-93E04B6F",
] as const;

type InvoiceState = "charging" | "paid" | "failed" | "retrying";
type Invoice = { month: number; state: InvoiceState };
type Frame = {
	day: number;
	invoices: readonly Invoice[];
	ms: number;
	/** The Retry payment button shows its press just before auto-play retries. */
	press?: boolean;
};

const STAMPS: Record<InvoiceState, string> = {
	charging: "Charging",
	paid: "Paid",
	failed: "Payment failed",
	retrying: "Retrying",
};

const DAY_MS = 110;
const SKIP_DAY_MS = 45;
const SWAP_MS = 300;

function monthOf(day: number) {
	let month = 0;
	while (month < PERIODS && day >= STARTS[month + 1]!) month += 1;
	return month;
}

function dateOf(day: number) {
	const month = monthOf(day);
	return `${MONTHS[month]} ${day - STARTS[month]! + 1}`;
}

/** Where `day` sits on the track, in periods from Aug 1. */
function positionOf(day: number) {
	const month = monthOf(day);
	return month + (day - STARTS[month]!) / (STARTS[month + 1]! - STARTS[month]!);
}

/** The renewal due today if this period has no invoice yet, otherwise the next boundary. */
function nextChargeOf(day: number, invoices: readonly Invoice[]) {
	const month = monthOf(day);
	const renewed = invoices.some((invoice) => invoice.month === month);
	return renewed ? STARTS[month + 1]! : STARTS[month]!;
}

function withState(
	invoices: readonly Invoice[],
	month: number,
	state: InvoiceState,
): Invoice[] {
	const others = invoices.filter((invoice) => invoice.month !== month);
	return [...others, { month, state }];
}

/** Moves time forward a day at a time, then renews at the boundary it reached. */
function renewalFrames(from: Frame, dayMs: number, fail: boolean): Frame[] {
	const frames: Frame[] = [];
	let day = from.day;
	let invoices = from.invoices;
	const push = (ms: number) => frames.push({ day, invoices, ms });
	const boundary = nextChargeOf(day, invoices);
	while (day < boundary) {
		day += 1;
		push(dayMs);
	}
	const month = monthOf(day);
	invoices = withState(invoices, month, "charging");
	push(1600);
	if (!fail) {
		invoices = withState(invoices, month, "paid");
		push(2200);
		return frames;
	}
	invoices = withState(invoices, month, "failed");
	push(2600);
	frames.push({ day, invoices, ms: 200, press: true });
	invoices = withState(invoices, month, "retrying");
	push(1600);
	invoices = withState(invoices, month, "paid");
	push(2200);
	return frames;
}

const START: Frame = {
	day: 46,
	invoices: [
		{ month: 0, state: "paid" },
		{ month: 1, state: "paid" },
	],
	ms: 1400,
};

/** One loop: October renews cleanly, November's charge fails and is paid on a retry. */
function cycleFrames(): Frame[] {
	const october = renewalFrames(START, DAY_MS, false);
	const november = renewalFrames(october.at(-1)!, DAY_MS, true);
	const frames = [START, ...october, ...november];
	const { invoices } = november.at(-1)!;
	let day = november.at(-1)!.day;
	while (day < STARTS[3]! + 18) {
		day += 1;
		frames.push({ day, invoices, ms: DAY_MS });
	}
	// The end state lands for a beat before the stage is told; the rest frame only loops when the stage stays put.
	frames.push({ day, invoices, ms: 1800 });
	frames.push({ day, invoices, ms: 4000 });
	return frames;
}

const CYCLE = cycleFrames();
const DONE = CYCLE.length - 1;
const SETTLED = CYCLE[DONE]!;
const RETRY_FRAME = CYCLE.findIndex((frame) =>
	frame.invoices.some((invoice) => invoice.state === "retrying"),
);

function InvoiceCard({
	invoice,
	depth,
	pressing,
	onRetry,
}: {
	invoice: Invoice;
	depth: number;
	pressing: boolean;
	onRetry: () => void;
}) {
	// A renewal raised while the scene watches is born at its boundary on the track; older ones just fade in.
	const [born] = useState(invoice.state === "charging");
	const failed = invoice.state === "failed";
	return (
		<li
			className="billing-subs__invoice"
			data-state={invoice.state}
			data-born={born ? "" : undefined}
			aria-hidden={depth > 0 ? true : undefined}
			inert={depth > 0}
			style={cssVars({ "--k": depth, "--b": invoice.month })}
		>
			<span className="billing-subs__invoice-row">
				<span className="billing-subs__invoice-id">
					{INVOICE_IDS[invoice.month]}
				</span>
				<span className="billing-subs__invoice-amount">KES 2,500</span>
			</span>
			<span className="billing-subs__invoice-row">
				<span className="billing-subs__stamp" data-state={invoice.state}>
					<Swap text={STAMPS[invoice.state]} />
				</span>
				{/* The Retry button takes the period's place, so the card never changes height. */}
				<span
					className="billing-subs__invoice-end"
					data-failed={failed ? "" : undefined}
				>
					<span
						className="billing-subs__invoice-period"
						aria-hidden={failed ? true : undefined}
					>
						{MONTHS[invoice.month]} 1 – {MONTHS[invoice.month + 1]} 1
					</span>
					<button
						type="button"
						className="billing-subs__primary"
						data-pressed={pressing ? "" : undefined}
						inert={!failed}
						onClick={onRetry}
					>
						<RotateCcwIcon className="billing-subs__icon" aria-hidden="true" />
						<span>
							Retry<span className="billing-subs__wide"> payment</span>
						</span>
					</button>
				</span>
			</span>
		</li>
	);
}

/**
 * Crossfades a label: the old text fades out in the same grid cell, so there is never a blank
 * frame, while the box eases to the incoming label's width instead of snapping.
 */
function Swap({ text }: { text: string }) {
	const [labels, setLabels] = useState([{ text, id: 0 }]);
	const [width, setWidth] = useState<number>();
	const latestRef = useRef<HTMLSpanElement>(null);
	const latest = labels[labels.length - 1]!;
	if (latest.text !== text) {
		setLabels([latest, { text, id: latest.id + 1 }]);
	}
	useEffect(() => {
		if (labels.length < 2) return;
		const timer = window.setTimeout(
			() => setLabels((current) => current.slice(-1)),
			SWAP_MS,
		);
		return () => window.clearTimeout(timer);
	}, [labels]);
	// Measured before paint and again when the web font swaps in. offsetWidth ignores the born
	// card's scale; the extra pixel covers its rounding so the label never truncates.
	useLayoutEffect(() => {
		const label = latestRef.current;
		if (!label) return;
		const measure = () => setWidth(label.offsetWidth + 1);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(label);
		return () => observer.disconnect();
	}, [latest.id]);
	return (
		<span
			className="billing-subs__swap"
			style={width === undefined ? undefined : { width }}
		>
			{labels.map((label, index) => (
				<span
					key={label.id}
					data-leaving={index < labels.length - 1 ? "" : undefined}
					aria-hidden={index < labels.length - 1 ? true : undefined}
				>
					<span ref={index === labels.length - 1 ? latestRef : undefined}>
						{label.text}
					</span>
				</span>
			))}
		</span>
	);
}

/** A plan that charges itself each month: time runs along the billing periods and every boundary renews. */
export function SubscriptionsScene({ active, onDone }: SceneProps) {
	const reduced = usePrefersReducedMotion();
	const [frames, setFrames] = useState<readonly Frame[]>(CYCLE);
	const [index, setIndex] = useState(DONE);
	const [cycle, setCycle] = useState(0);
	const [touched, setTouched] = useState(false);
	const [started, setStarted] = useState(false);
	const [wasPlaying, setWasPlaying] = useState(false);
	const done = useRef(onDone);
	const panelRef = useRef<HTMLDivElement>(null);
	const windowRef = useRef<HTMLDivElement>(null);
	const deckRef = useRef<HTMLOListElement>(null);
	const [drop, setDrop] = useState(0);

	// A new invoice starts on the track, so it needs the distance from the track down to the deck.
	useEffect(() => {
		const panel = panelRef.current;
		if (!panel) return;
		const measure = () => {
			const track = windowRef.current?.getBoundingClientRect();
			const deck = deckRef.current?.getBoundingClientRect();
			if (track && deck) setDrop(Math.round(deck.top - track.top));
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(panel);
		return () => observer.disconnect();
	}, []);
	const playing = active && !reduced;
	const atEnd = index >= frames.length - 1;
	const looping = !touched && frames === CYCLE;

	useEffect(() => {
		done.current = onDone;
	}, [onDone]);

	const restart = () => {
		setFrames(CYCLE);
		setIndex(0);
		setCycle((value) => value + 1);
	};

	// Decided during render, so the first frame on activation is already the cycle start: a first
	// visit, or a return after a finished untouched cycle, plays from the start; otherwise it resumes.
	if (playing !== wasPlaying) {
		setWasPlaying(playing);
		if (playing && (!started || (looping && index === DONE))) {
			setStarted(true);
			restart();
		}
	}

	useEffect(() => {
		if (!playing || (atEnd && !looping)) return;
		const timer = window.setTimeout(() => {
			if (atEnd) {
				restart();
				return;
			}
			if (looping && index + 1 === DONE) done.current?.();
			setIndex(index + 1);
		}, frames[index]!.ms);
		return () => window.clearTimeout(timer);
	}, [atEnd, frames, index, looping, playing]);

	const frame = reduced ? SETTLED : (frames[index] ?? SETTLED);
	const { day, invoices } = frame;
	const position = positionOf(day);
	const open = invoices.filter(
		(invoice) => invoice.state === "failed" || invoice.state === "retrying",
	).length;
	const busy = invoices.some((invoice) => invoice.state !== "paid");
	const states = new Set(invoices.map((invoice) => invoice.state));
	const status = states.has("failed")
		? "Payment failed"
		: states.has("retrying")
			? "Retrying payment"
			: states.has("charging")
				? "Renewing"
				: "Up to date";
	const tone = states.has("failed") ? "warning" : busy ? "running" : "success";
	const nextCharge = nextChargeOf(day, invoices);
	const daysLeft = nextCharge - day;
	const billed =
		invoices.filter((invoice) => invoice.state === "paid").length * PRICE;
	const deck = [...invoices].reverse().slice(0, 3);
	const canSkip = nextCharge < STARTS[PERIODS]!;

	const skip = () => {
		setTouched(true);
		const next = renewalFrames(frame, SKIP_DAY_MS, false);
		setFrames(next);
		setIndex(0);
	};

	const retry = () => {
		setTouched(true);
		setFrames(CYCLE);
		setIndex(RETRY_FRAME);
	};

	return (
		<div
			className="billing-scene billing-subs"
			data-scene="subscriptions"
			data-reduced={reduced ? "" : undefined}
		>
			<header className="billing-subs__head">
				<span className="billing-subs__who">
					<span className="billing-subs__title">Subscription</span>
					<span className="billing-subs__tag">Monthly</span>
				</span>
				<span className="billing-subs__status" data-tone={tone} role="status">
					<Swap text={status} />
					<span className="billing-subs__live" aria-hidden="true" />
				</span>
			</header>

			<div
				className="billing-subs__panel"
				ref={panelRef}
				style={cssVars({ "--cm": monthOf(day), "--drop": drop })}
			>
				<section className="billing-subs__plan" aria-label="Plan">
					<div className="billing-subs__plan-row">
						<span className="billing-subs__plan-name">Acme Pro</span>
						<span className="billing-subs__plan-state" role="status">
							<span
								className="billing-subs__note"
								data-open={open ? "" : undefined}
								aria-hidden={open ? undefined : true}
							>
								1 invoice open
							</span>
							<span className="billing-subs__pill">Active</span>
						</span>
					</div>
					<p className="billing-subs__price">
						<span className="billing-subs__amount">KES 2,500</span>
						<span className="billing-subs__per">/ month</span>
					</p>
					<p className="billing-subs__next">
						<span>Next charge {dateOf(nextCharge)}</span>
						<span className="billing-subs__countdown">
							{daysLeft === 0
								? "today"
								: `in ${daysLeft} ${daysLeft === 1 ? "day" : "days"}`}
						</span>
					</p>
				</section>

				<section className="billing-subs__periods" aria-label="Billing periods">
					<span className="billing-subs__label">Billing periods</span>
					<div className="billing-subs__window" ref={windowRef} key={cycle}>
						<div className="billing-subs__strip">
							{MONTHS.slice(0, PERIODS).map((month, at) => {
								const invoice = invoices.find((item) => item.month === at);
								return (
									<span
										key={month}
										className="billing-subs__period"
										style={cssVars({
											"--f": Math.min(Math.max(position - at, 0), 1),
										})}
									>
										<span className="billing-subs__period-head">
											<span
												className="billing-subs__mark"
												data-state={invoice?.state}
											/>
											<span className="billing-subs__month">{month}</span>
										</span>
										<span className="billing-subs__bar">
											<span className="billing-subs__elapsed" />
										</span>
									</span>
								);
							})}
							<span
								className="billing-subs__cursor"
								aria-hidden="true"
								style={cssVars({
									"--p": position,
									"--tick": frame.ms === SKIP_DAY_MS ? SKIP_DAY_MS : DAY_MS,
								})}
							>
								<span className="billing-subs__today">{dateOf(day)}</span>
							</span>
						</div>
					</div>
				</section>

				<section className="billing-subs__invoices" aria-label="Invoices">
					<span className="billing-subs__label">Invoices</span>
					<ol className="billing-subs__deck" key={cycle} ref={deckRef}>
						{deck.map((invoice, depth) => (
							<InvoiceCard
								key={invoice.month}
								invoice={invoice}
								depth={depth}
								pressing={frame.press === true}
								onRetry={retry}
							/>
						))}
					</ol>
				</section>
			</div>

			<footer className="billing-subs__foot">
				<span className="billing-subs__usage">
					<span
						className="billing-subs__live"
						data-tone={tone}
						aria-hidden="true"
					/>
					<AnimatedNumber
						key={cycle}
						value={billed}
						format={KES}
						locales={LOCALE}
					/>
					<span className="billing-subs__unit">
						billed
						<span className="billing-subs__wide">
							{" this year · renews " + dateOf(nextCharge)}
						</span>
					</span>
				</span>
				{reduced ? null : canSkip ? (
					<button
						type="button"
						className="billing-subs__pill-button"
						disabled={busy}
						onClick={skip}
					>
						<FastForwardIcon
							className="billing-subs__icon"
							aria-hidden="true"
						/>
						<span>
							Skip<span className="billing-subs__wide"> ahead</span> a month
						</span>
					</button>
				) : (
					<button
						type="button"
						className="billing-subs__pill-button"
						onClick={() => {
							setTouched(false);
							restart();
						}}
					>
						<RotateCcwIcon className="billing-subs__icon" aria-hidden="true" />
						Replay
					</button>
				)}
			</footer>
		</div>
	);
}
