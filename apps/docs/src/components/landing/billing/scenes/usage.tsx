"use client";

import { AnimatedNumber } from "@senly/react";
import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import { PlusIcon } from "lucide-react";
import { useEffect, useId, useReducer, useRef, useState } from "react";

import { usePrefersReducedMotion } from "../../kit/use-playback";
import { cssVars, KES_CENTS, LOCALE, type SceneProps } from "./scene-kit";

import "./billing-card.css";
import "./usage.css";

const DAYS = [4100, 5200, 3100, 6900, 7400, 9510, 12_000] as const;
const PEAK = Math.max(...DAYS) + 2000;
const TODAY = DAYS.length - 1;
const DAY_LABELS = ["Oct 1", "2", "3", "4", "5", "6", "Today"] as const;
const RATE = { amount: 5, currency: "KES" } as const;
const BURSTS = [
	262, 301, 248, 315, 276, 290, 305, 268, 297, 284, 259, 312, 286, 297,
] as const;
const SETTLED = BURSTS.length;
const PERIOD_CALLS = DAYS.reduce((total, day) => total + day, 0);
const BURST_CALLS = BURSTS.reduce((total, burst) => total + burst, 0);

const HISTORY = 5;
const VISIBLE = 3;
const PATHS = [
	"/v1/search",
	"/v1/embed",
	"/v1/chat",
	"/v1/search",
	"/v1/rank",
	"/v1/embed",
] as const;
const FIRST_EVENT_AT = 14 * 3600 + 2 * 60 + 3;

type MeterEvent = { id: string; path: string; at: number; fresh: boolean };

function requestId(seed: number) {
	return (
		"req_" +
		(Math.imul(seed + 1, 2_654_435_761) >>> 0)
			.toString(16)
			.padStart(8, "0")
			.slice(0, 6)
	);
}

const EVENTS: readonly MeterEvent[] = Array.from(
	{ length: HISTORY + BURSTS.length },
	(_, index) => ({
		id: requestId(index),
		path: PATHS[(index * 5) % PATHS.length]!,
		at: FIRST_EVENT_AT + index + Math.floor(index / 2),
		fresh: index >= HISTORY,
	}),
);

const INTRO_MS = 1600;
const BEAT_MS = 1300;
const LAND_MS = 1800;
const REST_MS = 4200;
const FLASH_MS = 1800;

type State = {
	cycle: number;
	beat: number;
	sent: number;
	touched: boolean;
	done: boolean;
};

type Action =
	| { type: "start" }
	| { type: "tick" }
	| { type: "done" }
	| { type: "settle" }
	| { type: "send" };

function reduce(state: State, action: Action): State {
	switch (action.type) {
		case "start":
			return state.touched
				? state
				: { ...state, cycle: state.cycle + 1, beat: 0, done: false };
		case "tick":
			return state.touched || state.beat >= SETTLED
				? state
				: { ...state, beat: state.beat + 1 };
		case "done":
			return { ...state, done: true };
		case "settle":
			return state.touched ? state : { ...state, beat: SETTLED };
		case "send":
			return { ...state, sent: state.sent + 1, touched: true };
	}
}

function clock(seconds: number) {
	const pad = (value: number) => String(value).padStart(2, "0");
	return (
		pad(Math.floor(seconds / 3600)) +
		":" +
		pad(Math.floor(seconds / 60) % 60) +
		":" +
		pad(seconds % 60)
	);
}

export function UsageScene({ active, onDone }: SceneProps) {
	const reduced = usePrefersReducedMotion();
	const [state, dispatch] = useReducer(reduce, {
		cycle: 0,
		beat: SETTLED,
		sent: 0,
		touched: false,
		done: false,
	});
	const [flash, setFlash] = useState(0);
	const groupId = useId();
	const [selectedDay, setSelectedDay] = useState<number>(TODAY);
	const started = useRef(false);
	const onDoneRef = useRef(onDone);
	const doneRef = useRef(state.done);
	const playing = active && !reduced && !state.touched;

	useEffect(() => {
		onDoneRef.current = onDone;
		doneRef.current = state.done;
	});

	useEffect(() => {
		if (reduced) dispatch({ type: "settle" });
	}, [reduced]);

	useEffect(() => {
		if (!playing || (started.current && !doneRef.current)) return;
		started.current = true;
		dispatch({ type: "start" });
	}, [playing]);

	useEffect(() => {
		if (!playing) return;
		const settled = state.beat >= SETTLED;
		const timer = window.setTimeout(
			() => {
				if (!settled) {
					dispatch({ type: "tick" });
				} else if (!state.done) {
					dispatch({ type: "done" });
					onDoneRef.current?.();
				} else {
					dispatch({ type: "start" });
				}
			},
			state.beat === 0
				? INTRO_MS
				: !settled
					? BEAT_MS
					: state.done
						? REST_MS
						: LAND_MS,
		);
		return () => window.clearTimeout(timer);
	}, [playing, state.beat, state.cycle, state.done]);

	useEffect(() => {
		if (flash === 0 || !active) return;
		const timer = window.setTimeout(() => setFlash(0), FLASH_MS);
		return () => window.clearTimeout(timer);
	}, [active, flash]);

	const arrived = BURSTS.slice(0, state.beat).reduce(
		(total, burst) => total + burst,
		0,
	);
	const pending = BURST_CALLS - arrived;
	const calls = PERIOD_CALLS - pending + state.sent;
	const amount = (calls * RATE.amount) / 100;
	const days = DAYS.map((day, index) =>
		index === TODAY ? day - pending + state.sent : day,
	);

	const autoEvents = EVENTS.slice(0, HISTORY + state.beat);
	const lastAt = autoEvents[autoEvents.length - 1]!.at;
	const offset = Math.max(0, state.sent - VISIBLE);
	const sentEvents = Array.from({ length: state.sent - offset }, (_, i) => {
		const index = offset + i;
		return {
			id: requestId(EVENTS.length + index),
			path: PATHS[(index * 3 + 2) % PATHS.length]!,
			at: lastAt + 2 + index * 2,
			fresh: true,
		};
	});
	const rows = [...autoEvents, ...sentEvents].reverse().slice(0, VISIBLE);
	const peak = Math.max(PEAK, Math.ceil(days[TODAY]! / 2000) * 2000);
	const selectedLabel =
		selectedDay === TODAY ? "Today" : `Oct ${selectedDay + 1}`;
	const streaming = playing && state.beat < SETTLED;

	const send = () => {
		setSelectedDay(TODAY);
		dispatch({ type: "send" });
		setFlash((value) => value + 1);
	};

	return (
		<div
			className="billing-scene billing-card billing-usage"
			data-scene="usage"
		>
			<header className="billing-card__head">
				<div className="billing-card__name">
					<span>API calls</span>
					<Badge variant="outline">api.call</Badge>
				</div>
				<span
					role="status"
					className="billing-card__status"
					data-live={streaming ? "" : undefined}
				>
					{flash ? "Recorded" : streaming ? "Live" : "Up to date"}
				</span>
			</header>
			<dl className="billing-card__totals">
				<div>
					<dt>Calls this month</dt>
					<dd aria-label={calls.toLocaleString(LOCALE) + " calls"}>
						<AnimatedNumber value={calls} locales={LOCALE} />
					</dd>
				</div>
				<div>
					<dt>Estimated bill</dt>
					<dd
						aria-label={new Intl.NumberFormat(LOCALE, KES_CENTS).format(amount)}
					>
						<AnimatedNumber
							value={amount}
							format={KES_CENTS}
							locales={LOCALE}
						/>
					</dd>
				</div>
			</dl>
			<section className="billing-usage__chart" aria-label="Daily API calls">
				<div className="billing-card__row">
					<span>Daily usage</span>
					<span className="billing-card__meta">
						{selectedLabel} · {days[selectedDay]!.toLocaleString(LOCALE)} calls
					</span>
				</div>
				<div className="billing-usage__plot billing-card__meta">
					<div className="billing-usage__scale" aria-hidden="true">
						<span>{Math.round(peak / 1000)}k</span>
						<span>{Math.round(peak / 2000)}k</span>
						<span>0</span>
					</div>
					<div
						className="billing-usage__bars"
						role="radiogroup"
						aria-label="Calls by day"
					>
						{days.map((value, index) => (
							<label key={index}>
								<input
									type="radio"
									name={groupId}
									aria-label={`Oct ${index + 1}, ${value.toLocaleString(LOCALE)} calls`}
									checked={index === selectedDay}
									onChange={() => setSelectedDay(index)}
								/>
								<span
									className="billing-usage__bar"
									style={cssVars({ "--h": value / peak })}
								/>
								<span>{DAY_LABELS[index]}</span>
							</label>
						))}
					</div>
				</div>
			</section>
			<section className="billing-usage__events" aria-label="Latest events">
				<div className="billing-card__row">
					<span>Latest events</span>
					<span className="billing-card__meta">Time</span>
				</div>
				<ol className="billing-card__meta">
					{rows.map((event, index) => (
						<li
							key={event.id}
							data-new={
								index === 0 &&
								event.fresh &&
								(state.cycle > 0 || state.sent > 0)
									? ""
									: undefined
							}
						>
							<code>{event.path}</code>
							<code className="billing-usage__req">{event.id}</code>
							<time>{clock(event.at)}</time>
						</li>
					))}
				</ol>
			</section>
			<footer className="billing-card__foot">
				<div>
					<span>
						{RATE.currency} {(RATE.amount / 100).toFixed(2)} per call
					</span>
					<span className="billing-card__meta">Resets Nov 1</span>
				</div>
				<Button onClick={send}>
					<PlusIcon aria-hidden="true" />
					Send event
				</Button>
			</footer>
		</div>
	);
}
