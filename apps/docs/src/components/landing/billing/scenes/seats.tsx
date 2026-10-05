"use client";

import { AnimatedNumber } from "@senly/react";
import { CheckIcon, MailIcon, MinusIcon, PlusIcon } from "lucide-react";
import {
	useEffect,
	useLayoutEffect,
	useReducer,
	useRef,
	useState,
	type ReactNode,
} from "react";

import { usePrefersReducedMotion } from "../../kit/use-playback";
import { cssVars, KES, LOCALE, type SceneProps } from "./scene-kit";

import "./seats.css";

const SEAT_PRICE = 500;
const SEAT_PRICE_LABEL = "KES " + SEAT_PRICE.toLocaleString(LOCALE);
const RENEWS = "Dec 1";
const START_SEATS = 5;
/** The demo's own ceiling for the stepper; Senly sets none. */
const MAX_SEATS = 12;
/** Workspace addresses in the order they join. */
const POOL = [
	"eng@senlylabs.co",
	"design@senlylabs.co",
	"ops@senlylabs.co",
	"product@senlylabs.co",
	"support@senlylabs.co",
	"sales@senlylabs.co",
] as const;
/** A cycle opens with three people on the team and two invites out. */
const START_JOINED = 3;
const START_INVITED = 2;
/** Activity rows on screen; older ones close as new ones arrive. */
const ROWS = 3;

const PRESS_MS = 220;
const ADDING_MS = 1300;
const ADDED_MS = 2200;
const VISITOR_JOIN_MS = 1600;
const HINT_MS = 2400;
/** The old label fades out while the new one fades in just behind it, so there is never a blank frame. */
const SWAP_MS = 320;
/** Longer than the stage's done beat plus its fade, so a rewind never shows on screen. */
const HIDDEN_RESET_MS = 1200;

type InviteState = "hidden" | "invited" | "waiting" | "joined";
/** The bottom slot: the next invoice, the full-team prompt, then the seat being added. */
type Slot = "invoice" | "prompt" | "pressed" | "adding" | "added";

type CycleAction = "join" | "invite" | "press" | "done" | "loop";

/** Auto-play, one named beat per entry: how long it holds, then what happens. */
const CYCLE: readonly {
	beat: string;
	ms: number;
	next: CycleAction;
	done?: true;
}[] = [
	{ beat: "rest", ms: 3200, next: "join" },
	{ beat: "joined", ms: 3000, next: "join" },
	{ beat: "all-used", ms: 3000, next: "invite" },
	{ beat: "waiting", ms: 3400, next: "press" },
	// Reached once the seat is added and the slot is back on the invoice.
	{ beat: "settled", ms: 2000, next: "done", done: true },
	{ beat: "linger", ms: 6000, next: "loop" },
];
const SETTLED_STEP = CYCLE.findIndex((entry) => entry.done);

type State = {
	run: number;
	step: number;
	seats: number;
	invites: readonly InviteState[];
	slot: Slot;
	/** The waiting invite the prompt names; kept while the prompt fades out. */
	asking: number | null;
	/** The invite the last added seat went to, if any. */
	joined: number | null;
	updated: boolean;
	hint: boolean;
};

type Action =
	| { type: "beat" }
	| { type: "reset"; fresh: boolean }
	| { type: "end" }
	| { type: "join" }
	| { type: "add-seat" }
	| { type: "seat-ready" }
	| { type: "settle" }
	| { type: "remove-seat" }
	| { type: "clear-hint" };

const START: State = {
	run: 0,
	step: 0,
	seats: START_SEATS,
	invites: POOL.map((_, index) =>
		index < START_JOINED
			? "joined"
			: index < START_JOINED + START_INVITED
				? "invited"
				: "hidden",
	),
	slot: "invoice",
	asking: null,
	joined: null,
	updated: false,
	hint: false,
};

const END: State = {
	...START,
	seats: POOL.length,
	invites: POOL.map(() => "joined"),
	updated: true,
};

function usedOf(invites: readonly InviteState[]) {
	return invites.filter((invite) => invite === "joined").length;
}

/** The oldest open invite takes a free seat. */
function join(state: State): State {
	const next = state.invites.findIndex(
		(invite) => invite === "invited" || invite === "waiting",
	);
	if (next < 0 || usedOf(state.invites) >= state.seats) return state;
	return {
		...state,
		invites: state.invites.map((invite, index) =>
			index === next ? "joined" : invite,
		),
	};
}

/** The next address is invited; `settled` turns it into a waiting invite when every seat is taken. */
function invite(state: State): State {
	const next = state.invites.indexOf("hidden");
	if (next < 0) return state;
	return {
		...state,
		invites: state.invites.map((current, index) =>
			index === next ? "invited" : current,
		),
	};
}

/**
 * Open invites wait while every seat is taken and go back to invited once one frees up; a waiting
 * invite raises the prompt. Left alone while a seat is being added, so its invite can take it.
 */
function settled(state: State): State {
	if (state.slot === "pressed" || state.slot === "adding") return state;
	const full = usedOf(state.invites) >= state.seats;
	const invites = state.invites.map((entry) =>
		full && entry === "invited"
			? "waiting"
			: !full && entry === "waiting"
				? "invited"
				: entry,
	);
	const asking = invites.lastIndexOf("waiting");
	return {
		...state,
		invites,
		asking: asking < 0 ? state.asking : asking,
		slot:
			state.slot === "invoice" && asking >= 0
				? "prompt"
				: state.slot === "prompt" && asking < 0
					? "invoice"
					: state.slot,
	};
}

/** Ends the current auto-play beat and enters the next one. */
function beat(state: State): State {
	const step = state.step + 1;
	switch (CYCLE[state.step]!.next) {
		case "join":
			return { ...join(state), step };
		case "invite":
			return { ...invite(state), step };
		case "press":
			return { ...state, slot: "pressed", step };
		case "done":
			return { ...state, step };
		case "loop":
			return { ...START, run: state.run };
	}
}

function reduce(state: State, action: Action): State {
	return settled(apply(state, action));
}

function apply(state: State, action: Action): State {
	switch (action.type) {
		case "beat":
			return beat(state);
		case "reset":
			return { ...START, run: action.fresh ? state.run + 1 : state.run };
		case "end":
			return { ...END, run: state.run + 1 };
		case "join":
			return join(state);
		case "add-seat":
			if (state.seats >= MAX_SEATS) return state;
			return {
				...state,
				seats: state.seats + 1,
				slot: "adding",
				joined: null,
				updated: true,
				hint: false,
			};
		case "seat-ready": {
			// The newest waiting invite takes the new seat.
			const waiting = state.invites.lastIndexOf("waiting");
			return {
				...state,
				slot: "added",
				joined: waiting < 0 ? null : waiting,
				invites: state.invites.map((entry, index) =>
					index === waiting ? "joined" : entry,
				),
			};
		}
		case "settle":
			return { ...state, slot: "invoice" };
		case "remove-seat":
			if (state.seats <= Math.max(1, usedOf(state.invites))) {
				return { ...state, hint: true };
			}
			return {
				...state,
				seats: state.seats - 1,
				updated: true,
				hint: false,
			};
		case "clear-hint":
			return { ...state, hint: false };
	}
}

/** The one timer: seat changes play out first, then the auto-play beat, then a visitor's open invites and hint. */
function nextOf(
	state: State,
	auto: boolean,
): { ms: number; action: Action } | null {
	switch (state.slot) {
		case "pressed":
			return { ms: PRESS_MS, action: { type: "add-seat" } };
		case "adding":
			return { ms: ADDING_MS, action: { type: "seat-ready" } };
		case "added":
			return { ms: ADDED_MS, action: { type: "settle" } };
	}
	if (auto) return { ms: CYCLE[state.step]!.ms, action: { type: "beat" } };
	if (state.invites.includes("invited")) {
		return { ms: VISITOR_JOIN_MS, action: { type: "join" } };
	}
	if (state.hint) return { ms: HINT_MS, action: { type: "clear-hint" } };
	return null;
}

/** Crossfades a label in one grid cell: the old one fades out as the new one fades in. */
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
		<span className="billing-seats__swap">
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

/** Opens and closes its child with a grid-rows transition, so heights never jump. */
function Reveal({ open, children }: { open: boolean; children: ReactNode }) {
	return (
		<div
			className="billing-seats__reveal"
			data-open={open ? "" : undefined}
			inert={!open}
		>
			<div>{children}</div>
		</div>
	);
}

/** Per-seat billing: seats are capacity the team buys, invites use them, and the bill is seats × price. */
export function SeatsScene({ active, onDone }: SceneProps) {
	const reduced = usePrefersReducedMotion();
	const [state, dispatch] = useReducer(reduce, START);
	const [touched, setTouched] = useState(false);
	const autoplay = active && !touched && !reduced;
	const doneRef = useRef(onDone);
	doneRef.current = onDone;
	const { seats, invites, slot } = state;
	const used = usedOf(invites);
	const invited = invites.filter((entry) => entry === "invited").length;
	const waiting = invites.filter((entry) => entry === "waiting").length;
	const finished = state.step > SETTLED_STEP;

	useLayoutEffect(() => {
		if (reduced) dispatch({ type: "end" });
	}, [reduced]);

	// A layout effect, so the first painted frame of a new cycle is already its start.
	useLayoutEffect(() => {
		if (!autoplay) return;
		if (state.run === 0 || finished || state.step === 0) {
			dispatch({ type: "reset", fresh: true });
		}
	}, [autoplay]);

	useEffect(() => {
		if (!active) return;
		const next = nextOf(state, autoplay);
		if (!next) return;
		const announce =
			next.action.type === "beat" && CYCLE[state.step]!.done === true;
		const timer = window.setTimeout(() => {
			if (announce) doneRef.current?.();
			dispatch(next.action);
		}, next.ms);
		return () => window.clearTimeout(timer);
	}, [active, autoplay, state]);

	// Once a finished cycle has left the screen, rewind it so the next visit opens on the start.
	useEffect(() => {
		if (active || touched || reduced || !finished) return;
		const timer = window.setTimeout(
			() => dispatch({ type: "reset", fresh: true }),
			HIDDEN_RESET_MS,
		);
		return () => window.clearTimeout(timer);
	}, [active, touched, reduced, finished]);

	const press = (action: "add-seat" | "remove-seat") => {
		setTouched(true);
		dispatch({ type: action });
	};

	const status =
		slot === "pressed" || slot === "adding"
			? { label: "Adding seat", tone: "running" }
			: slot === "added"
				? { label: "Updated", tone: "success" }
				: waiting > 0
					? {
							label:
								waiting === 1
									? "Needs a seat"
									: waiting + " waiting for a seat",
							tone: "warning",
						}
					: invited > 0
						? {
								label:
									invited + (invited === 1 ? " invite" : " invites") + " open",
								tone: "neutral",
							}
						: state.updated
							? { label: "Updated", tone: "success" }
							: { label: "Active", tone: "neutral" };

	// A seat for a waiting invite is added from the prompt; any other seat goes straight to the confirmation.
	const layer =
		slot === "pressed" || slot === "adding"
			? waiting > 0
				? "prompt"
				: "added"
			: slot;

	return (
		<div
			className="billing-scene billing-seats"
			data-scene="seats"
			data-slot={slot}
		>
			<header className="billing-seats__head">
				<span className="billing-seats__who">
					<span className="billing-seats__title">Senly Labs</span>
					<span className="billing-seats__tag">
						Team · {SEAT_PRICE_LABEL} / seat
					</span>
				</span>
				<span
					className="billing-seats__status"
					data-tone={status.tone}
					role="status"
				>
					<Swap text={status.label} />
					<span className="billing-seats__live" aria-hidden="true" />
				</span>
			</header>

			<div className="billing-seats__panel">
				<div className="billing-seats__body">
					<div className="billing-seats__hero" key={state.run}>
						<p className="billing-seats__usage">
							<AnimatedNumber value={used} locales={LOCALE} />
							<span className="billing-seats__muted"> of </span>
							<AnimatedNumber value={seats} locales={LOCALE} />
							<span className="billing-seats__muted"> seats used</span>
						</p>
						<span className="billing-seats__meter" aria-hidden="true">
							{Array.from({ length: MAX_SEATS }, (_, index) => (
								<span
									key={index}
									data-gone={index >= seats ? "" : undefined}
									data-used={index < used ? "" : undefined}
									data-new={
										slot === "adding" && index === seats - 1 ? "" : undefined
									}
								/>
							))}
						</span>
						<dl className="billing-seats__receipt">
							<div>
								<dt>Seats</dt>
								<dd>
									<AnimatedNumber value={seats} locales={LOCALE} />
								</dd>
							</div>
							<div>
								<dt>Price per seat</dt>
								<dd>{SEAT_PRICE_LABEL}</dd>
							</div>
							<div data-total="">
								<dt>Monthly total</dt>
								<dd>
									<AnimatedNumber
										value={seats * SEAT_PRICE}
										format={KES}
										locales={LOCALE}
									/>
									<span className="billing-seats__per"> / month</span>
								</dd>
							</div>
						</dl>
					</div>

					<div className="billing-seats__activity">
						<p className="billing-seats__label">Team activity</p>
						<ul className="billing-seats__invites" key={state.run}>
							{POOL.map((email, index) => ({ email, index }))
								.reverse()
								.map(({ email, index }) => {
									const entry = invites[index]!;
									// Newest first: the rank is how many later addresses are already listed.
									const rank = invites
										.slice(index + 1)
										.filter((later) => later !== "hidden").length;
									const pill = entry === "hidden" ? "invited" : entry;
									return (
										<li
											key={email}
											data-rank={rank}
											style={cssVars({ "--i": rank })}
										>
											<Reveal open={entry !== "hidden" && rank < ROWS}>
												<div className="billing-seats__row">
													<MailIcon
														className="billing-seats__icon"
														aria-hidden="true"
													/>
													<span className="billing-seats__email">{email}</span>
													<span
														className="billing-seats__pill"
														data-state={pill}
													>
														<Swap
															text={
																pill === "joined"
																	? "Joined"
																	: pill === "waiting"
																		? "Waiting"
																		: "Invited"
															}
														/>
													</span>
												</div>
											</Reveal>
										</li>
									);
								})}
						</ul>
					</div>

					<div className="billing-seats__slot" data-layer={layer}>
						<div
							className="billing-seats__layer"
							data-on={layer === "invoice" ? "" : undefined}
						>
							<span className="billing-seats__slot-title">
								Next invoice · {RENEWS}
							</span>
							<span className="billing-seats__slot-line">
								Team seats × {seats}
							</span>
							<span className="billing-seats__slot-note">
								Seat changes are billed here. Nothing is charged today.
							</span>
							<span className="billing-seats__amount" key={state.run}>
								<AnimatedNumber
									value={seats * SEAT_PRICE}
									format={KES}
									locales={LOCALE}
								/>
							</span>
						</div>
						<div
							className="billing-seats__layer"
							data-on={layer === "prompt" ? "" : undefined}
						>
							<span className="billing-seats__slot-title">Team is full</span>
							<span className="billing-seats__slot-line">
								{state.asking === null
									? ""
									: POOL[state.asking] + " is waiting"}
							</span>
							<span className="billing-seats__slot-note">
								Add 1 seat · +{SEAT_PRICE_LABEL} / month from the{" "}
								<span className="billing-seats__nowrap">{RENEWS} invoice</span>
							</span>
							<button
								type="button"
								className="billing-seats__primary"
								data-pressed={slot === "pressed" ? "" : undefined}
								onClick={() => press("add-seat")}
							>
								<PlusIcon className="size-3.5" />
								<Swap text={slot === "adding" ? "Adding" : "Add seat"} />
							</button>
						</div>
						<div
							className="billing-seats__layer"
							data-on={layer === "added" ? "" : undefined}
						>
							<span className="billing-seats__slot-title">
								<span className="billing-seats__check" aria-hidden="true">
									<CheckIcon strokeWidth={3} />
								</span>
								Seat added
							</span>
							<span className="billing-seats__slot-line">
								{state.joined === null
									? "Nothing is charged today"
									: POOL[state.joined] + " joined the team"}
							</span>
							<span className="billing-seats__slot-note">
								{seats} seats from {RENEWS} · +{SEAT_PRICE_LABEL} / month
							</span>
						</div>
					</div>
				</div>
			</div>

			<footer
				className="billing-seats__foot"
				data-hint={state.hint ? "" : undefined}
			>
				<span className="billing-seats__line">
					<span
						className="billing-seats__live"
						data-tone={slot === "adding" ? "running" : "neutral"}
						aria-hidden="true"
					/>
					<span key={state.run}>
						<AnimatedNumber value={seats} locales={LOCALE} />
						<span className="billing-seats__muted"> seats · </span>
						<AnimatedNumber
							value={seats * SEAT_PRICE}
							format={KES}
							locales={LOCALE}
						/>
						<span className="billing-seats__per-month billing-seats__muted">
							{" "}
							/ month
						</span>
						<span className="billing-seats__renews billing-seats__muted">
							{" · renews " + RENEWS}
						</span>
					</span>
				</span>
				<span
					className="billing-seats__hint"
					aria-hidden={state.hint ? undefined : true}
				>
					{used + (used === 1 ? " seat" : " seats") + " in use"}
				</span>
				<span
					className="billing-seats__stepper"
					role="group"
					aria-label="Seats"
				>
					<button
						type="button"
						aria-label="Remove a seat"
						aria-disabled={seats <= Math.max(1, used) ? true : undefined}
						onClick={() => press("remove-seat")}
					>
						<MinusIcon className="size-3.5" />
					</button>
					<span className="billing-seats__count" key={state.run}>
						<AnimatedNumber value={seats} locales={LOCALE} />
					</span>
					<button
						type="button"
						aria-label="Add a seat"
						disabled={seats >= MAX_SEATS}
						onClick={() => press("add-seat")}
					>
						<PlusIcon className="size-3.5" />
					</button>
				</span>
			</footer>
		</div>
	);
}
