"use client";

import { AnimatedNumber } from "@senly/react";
import { PlusIcon } from "lucide-react";
import { useEffect, useReducer, useRef, useState } from "react";

import { usePrefersReducedMotion } from "../../kit/use-playback";
import { cssVars, KES_CENTS, LOCALE, type SceneProps } from "./scene-kit";

import "./usage.css";

/** Calls per day from Oct 1; the last day is today and fills in as events arrive. */
const DAYS = [4100, 5200, 3100, 6900, 7400, 9510, 12_000] as const;
const PEAK = Math.max(...DAYS);
const TODAY = DAYS.length - 1;
const DAY_LABELS = ["Oct 1", "2", "3", "4", "5", "6", "Today"] as const;
/** The price's unit_amount in minor units: KES 0.05 a call. */
const UNIT_AMOUNT = 5;
/** Calls counted between two shown events. The stream shows the newest event; the meter counts every one. */
const BURSTS = [
	262, 301, 248, 315, 276, 290, 305, 268, 297, 284, 259, 312, 286, 297,
] as const;
const SETTLED = BURSTS.length;
const PERIOD_CALLS = DAYS.reduce((total, day) => total + day, 0);
const BURST_CALLS = BURSTS.reduce((total, burst) => total + burst, 0);

/** Events already in the list when a cycle starts. Three rows show; the fourth slides out under them. */
const HISTORY = 5;
const VISIBLE = 4;
const PATHS = [
	"/v1/search",
	"/v1/embed",
	"/v1/chat",
	"/v1/search",
	"/v1/rank",
	"/v1/embed",
] as const;
const FIRST_EVENT_AT = 14 * 3600 + 2 * 60 + 3;

/** `fresh` events arrive after the list first shows, so they open in at the top. */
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
/** The settled state holds this long before the scene reports its cycle done. */
const LAND_MS = 1800;
/** If the stage stays on this scene after it reported done, the next cycle starts after this. */
const REST_MS = 4200;
const FLASH_MS = 1800;

type State = {
	/** Each auto-play cycle remounts the panel so it enters fresh instead of rolling numbers backwards. */
	cycle: number;
	beat: number;
	/** Events the visitor sent; they stop auto-play. */
	sent: number;
	touched: boolean;
	/** The cycle reached its end and reported done; re-activating starts a fresh one. */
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

const SWAP_MS = 300;

/** Crossfades a label: the old text holds the same grid cell while it fades out, so there is never a blank frame. */
function Swap({ text }: { text: string }) {
	const [labels, setLabels] = useState([{ text, id: 0 }]);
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
	return (
		<span className="billing-usage__swap">
			{labels.map((label, index) => (
				<span
					key={label.id}
					data-leaving={index < labels.length - 1 ? "" : undefined}
					aria-hidden={index < labels.length - 1 ? true : undefined}
				>
					{label.text}
				</span>
			))}
		</span>
	);
}

/** Metered API calls: each request records an `api.call` event, the meter counts them, and the count lands on the next invoice. */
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

	// The first activation, and any activation after a finished cycle, plays a fresh cycle; a paused one resumes.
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
	const amount = (calls * UNIT_AMOUNT) / 100;
	const days = DAYS.map((day, index) =>
		index === TODAY ? day - pending + state.sent : day,
	);

	const autoEvents = EVENTS.slice(0, HISTORY + state.beat);
	const lastAt = autoEvents[autoEvents.length - 1]!.at;
	const sentEvents = Array.from({ length: state.sent }, (_, index) => ({
		id: requestId(EVENTS.length + index),
		path: PATHS[(index * 3 + 2) % PATHS.length]!,
		at: lastAt + 2 + index * 2,
		fresh: true,
	}));
	const rows = [...autoEvents, ...sentEvents].reverse().slice(0, VISIBLE);
	// Cycle 0 is the settled first render; only a played cycle or a visitor's event animates rows in.
	const enters = state.cycle > 0;
	const streaming = playing && state.beat < SETTLED;

	const send = () => {
		dispatch({ type: "send" });
		setFlash((value) => value + 1);
	};

	return (
		<div className="billing-scene billing-usage" data-scene="usage">
			<header className="billing-usage__head">
				<span className="billing-usage__who">
					<span className="billing-usage__title">API calls</span>
					<span className="billing-usage__tag">api.call</span>
				</span>
				<span className="billing-usage__status" role="status">
					<Swap text={flash > 0 ? "Event recorded" : "Live"} />
					<span
						className="billing-usage__live"
						data-tone="success"
						data-pulse={streaming ? "" : undefined}
						aria-hidden="true"
					/>
				</span>
			</header>

			<div className="billing-usage__panel">
				<div
					key={state.cycle}
					className="billing-usage__body"
					data-enter={enters ? "" : undefined}
				>
					<section
						className="billing-usage__hero"
						aria-label="Calls this period"
					>
						<div className="billing-usage__row">
							<span className="billing-usage__meta">Calls this period</span>
							<span className="billing-usage__meta">Oct 1 to Nov 1</span>
						</div>
						<span className="billing-usage__count">
							<AnimatedNumber value={calls} locales={LOCALE} />
						</span>
						<div
							className="billing-usage__bars"
							role="img"
							aria-label={
								"Calls per day from Oct 1 to today, " +
								days[TODAY]!.toLocaleString(LOCALE) +
								" today"
							}
						>
							{days.map((value, index) => (
								<span
									key={index}
									data-today={index === TODAY ? "" : undefined}
									style={cssVars({
										"--h": Math.min(value / PEAK, 1),
										"--i": index,
									})}
								/>
							))}
						</div>
						<div className="billing-usage__axis" aria-hidden="true">
							{DAY_LABELS.map((label, index) => (
								<span key={label} data-today={index === TODAY ? "" : undefined}>
									{label}
								</span>
							))}
						</div>
					</section>

					<section className="billing-usage__events" aria-label="Latest events">
						<div className="billing-usage__row">
							<span className="billing-usage__meta">Latest events</span>
							<span className="billing-usage__meta">Counted per event</span>
						</div>
						<ol className="billing-usage__list">
							{rows.map((event, index) => (
								<li
									key={event.id}
									className="billing-usage__event"
									data-open={
										event.fresh && (enters || state.sent > 0) ? "" : undefined
									}
									data-latest={index === 0 ? "" : undefined}
									style={cssVars({ "--i": index })}
								>
									<div>
										<div className="billing-usage__event-row">
											<span className="billing-usage__dot" aria-hidden="true" />
											<span className="billing-usage__path">{event.path}</span>
											<span className="billing-usage__req">{event.id}</span>
											<span className="billing-usage__time">
												{clock(event.at)}
											</span>
										</div>
									</div>
								</li>
							))}
						</ol>
					</section>

					<dl className="billing-usage__invoice">
						<div>
							<dt>Next invoice</dt>
							<dd>Billed monthly</dd>
						</div>
						<div data-total="">
							<dt>
								<AnimatedNumber value={calls} locales={LOCALE} />
								<span className="billing-usage__wide"> calls</span>
								{" × KES 0.05"}
							</dt>
							<dd>
								<AnimatedNumber
									value={amount}
									format={KES_CENTS}
									locales={LOCALE}
								/>
							</dd>
						</div>
					</dl>
				</div>
			</div>

			<footer className="billing-usage__foot">
				<span className="billing-usage__line">
					<span
						className="billing-usage__live"
						data-tone={streaming ? "running" : undefined}
						data-pulse={streaming ? "" : undefined}
						aria-hidden="true"
					/>
					<span key={state.cycle}>
						<AnimatedNumber
							value={amount}
							format={KES_CENTS}
							locales={LOCALE}
						/>
						<span className="billing-usage__unit billing-usage__wide">
							{" "}
							this period
						</span>
					</span>
					<span className="billing-usage__unit">·</span>
					<span className="billing-usage__unit">resets Nov 1</span>
				</span>
				<button
					type="button"
					className="billing-usage__primary"
					aria-label="Send event"
					onClick={send}
				>
					<PlusIcon aria-hidden="true" strokeWidth={2.25} />
					<span className="billing-usage__primary-label">Send event</span>
				</button>
			</footer>
		</div>
	);
}
