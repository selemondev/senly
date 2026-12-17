"use client";

import { AnimatedNumber } from "@senly/react";
import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import { FastForwardIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { usePrefersReducedMotion } from "../../kit/use-playback";
import { cssVars, KES, LOCALE, type SceneProps } from "./scene-kit";

import "./billing-card.css";
import "./subscriptions.css";

const PRICE = { amount: 250_000, currency: "KES" } as const;
const priceLabel =
	PRICE.currency + " " + (PRICE.amount / 100).toLocaleString(LOCALE);

const MONTHS = ["Aug", "Sep", "Oct", "Nov", "Dec", "Jan"] as const;
const STARTS = [0, 31, 61, 92, 122, 153] as const;
const PERIODS = 5;
const INVOICE_IDS = [
	"INV-000001",
	"INV-000002",
	"INV-000003",
	"INV-000004",
	"INV-000005",
] as const;

type InvoiceState = "charging" | "paid" | "failed" | "retrying";
type Invoice = { month: number; state: InvoiceState };
type Frame = {
	day: number;
	invoices: readonly Invoice[];
	ms: number;
	press?: boolean;
};

const STAMPS: Record<InvoiceState, string> = {
	charging: "Charging",
	paid: "Paid",
	failed: "Failed",
	retrying: "Retrying",
};

const DAY_MS = 110;
const SKIP_DAY_MS = 45;

function monthOf(day: number) {
	let month = 0;
	while (month < PERIODS && day >= STARTS[month + 1]!) month += 1;
	return month;
}

function dateOf(day: number) {
	const month = monthOf(day);
	return `${MONTHS[month]} ${day - STARTS[month]! + 1}`;
}

function positionOf(day: number) {
	const month = monthOf(day);
	return month + (day - STARTS[month]!) / (STARTS[month + 1]! - STARTS[month]!);
}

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

export function SubscriptionsScene({ active, onDone }: SceneProps) {
	const reduced = usePrefersReducedMotion();
	const [frames, setFrames] = useState<readonly Frame[]>(CYCLE);
	const [index, setIndex] = useState(DONE);
	const [cycle, setCycle] = useState(0);
	const [touched, setTouched] = useState(false);
	const [started, setStarted] = useState(false);
	const [wasPlaying, setWasPlaying] = useState(false);
	const done = useRef(onDone);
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
		(invoices.filter((invoice) => invoice.state === "paid").length *
			PRICE.amount) /
		100;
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
			className="billing-scene billing-card billing-subs"
			data-scene="subscriptions"
		>
			<header className="billing-card__head">
				<div className="billing-card__name">
					<span>Acme Pro</span>
					<Badge variant="outline">Monthly</Badge>
				</div>
				<span className="billing-card__status" role="status" data-tone={tone}>
					{status}
				</span>
			</header>
			<dl className="billing-card__totals">
				<div>
					<dt>Monthly price</dt>
					<dd>{priceLabel}</dd>
				</div>
				<div>
					<dt>Next charge</dt>
					<dd>{dateOf(nextCharge)}</dd>
				</div>
			</dl>
			<section className="billing-subs__periods" aria-label="Billing periods">
				<div className="billing-card__row">
					<span>Billing periods</span>
					<span className="billing-card__meta">
						{dateOf(day)} ·{" "}
						{daysLeft === 0
							? "Due today"
							: daysLeft === 1
								? "1 day left"
								: `${daysLeft} days left`}
					</span>
				</div>
				<ol className="billing-subs__months">
					{MONTHS.slice(0, PERIODS).map((month, at) => (
						<li
							key={month}
							aria-current={monthOf(day) === at ? "date" : undefined}
							className="billing-card__meta"
						>
							<span
								style={cssVars({
									"--fill": Math.min(Math.max(position - at, 0), 1),
									"--tick": frame.ms === SKIP_DAY_MS ? SKIP_DAY_MS : DAY_MS,
								})}
							/>
							{month}
						</li>
					))}
				</ol>
			</section>
			<section className="billing-subs__history" aria-label="Invoices">
				<div className="billing-card__row">
					<span>Recent invoices</span>
					<span className="billing-card__meta">
						{busy ? "1 open" : "All paid"}
					</span>
				</div>
				<ol key={cycle}>
					{deck.map((invoice) => (
						<li key={invoice.month} data-state={invoice.state}>
							<div>
								<code>{INVOICE_IDS[invoice.month]}</code>
								<span className="billing-card__meta">
									{MONTHS[invoice.month]} 1 – {MONTHS[invoice.month + 1]} 1
								</span>
							</div>
							<Badge variant="secondary">{STAMPS[invoice.state]}</Badge>
							<span>{priceLabel}</span>
						</li>
					))}
				</ol>
			</section>
			<footer className="billing-card__foot">
				<div>
					<span className="billing-card__meta">Paid this year</span>
					<AnimatedNumber
						key={cycle}
						value={billed}
						format={KES}
						locales={LOCALE}
					/>
				</div>
				{states.has("failed") ? (
					<Button data-pressed={frame.press ? "" : undefined} onClick={retry}>
						<RotateCcwIcon aria-hidden="true" />
						Retry payment
					</Button>
				) : reduced ? null : canSkip || busy ? (
					<Button disabled={busy} onClick={skip}>
						<FastForwardIcon aria-hidden="true" />
						Skip a month
					</Button>
				) : (
					<Button
						onClick={() => {
							setTouched(false);
							restart();
						}}
					>
						<RotateCcwIcon aria-hidden="true" />
						Replay
					</Button>
				)}
			</footer>
		</div>
	);
}
