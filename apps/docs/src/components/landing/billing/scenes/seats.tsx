"use client";

import { AnimatedNumber } from "@senly/react";
import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import { MinusIcon, PlusIcon } from "lucide-react";
import {
	useEffect,
	useLayoutEffect,
	useReducer,
	useRef,
	useState,
} from "react";

import { usePrefersReducedMotion } from "../../kit/use-playback";
import { KES, LOCALE, type SceneProps } from "./scene-kit";

import "./billing-card.css";
import "./seats.css";

const SEAT_PRICE = { amount: 50_000, currency: "KES" } as const;
const SEAT_PRICE_LABEL =
	SEAT_PRICE.currency + " " + (SEAT_PRICE.amount / 100).toLocaleString(LOCALE);
const RENEWS = "Dec 1";
const START_SEATS = 5;
const MAX_SEATS = 12;
const POOL = [
	"eng@senlylabs.co",
	"design@senlylabs.co",
	"ops@senlylabs.co",
	"product@senlylabs.co",
	"support@senlylabs.co",
	"sales@senlylabs.co",
] as const;
const START_JOINED = 3;
const START_INVITED = 2;
const ROWS = 3;

const PRESS_MS = 220;
const ADDING_MS = 1300;
const ADDED_MS = 2200;
const VISITOR_JOIN_MS = 1600;
const HINT_MS = 2400;

const HIDDEN_RESET_MS = 1200;

type InviteState = "hidden" | "invited" | "waiting" | "joined";
type Slot = "invoice" | "prompt" | "pressed" | "adding" | "added";

type CycleAction = "join" | "invite" | "press" | "done" | "loop";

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
	asking: number | null;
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
				slot: "invoice",
				updated: true,
				hint: false,
			};
		case "clear-hint":
			return { ...state, hint: false };
	}
}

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

	const adding = slot === "adding";
	const total = (seats * SEAT_PRICE.amount) / 100;
	const remaining = seats - used;
	const status = adding
		? "Adding seat"
		: waiting
			? "Seat needed"
			: invited
				? `${invited} pending`
				: state.updated
					? "Updated"
					: "Active";
	const activity = POOL.flatMap((email, i) =>
		invites[i] === "hidden" ? [] : [{ email, entry: invites[i] }],
	)
		.reverse()
		.slice(0, ROWS);

	return (
		<div
			className="billing-scene billing-card billing-seats"
			data-scene="seats"
			data-slot={slot}
		>
			<header className="billing-card__head">
				<div className="billing-card__name">
					<span>Senly Labs</span>
					<Badge variant="outline">Team</Badge>
				</div>
				<span
					className="billing-card__status"
					data-pending={waiting || invited || adding ? "" : undefined}
					role="status"
				>
					{status}
				</span>
			</header>
			<dl className="billing-card__totals">
				<div>
					<dt>Seats used</dt>
					<dd aria-label={`${used} of ${seats} seats used`}>
						<AnimatedNumber value={used} locales={LOCALE} />{" "}
						<span className="billing-seats__capacity">/ {seats}</span>
					</dd>
				</div>
				<div>
					<dt>Monthly total</dt>
					<dd aria-label={new Intl.NumberFormat(LOCALE, KES).format(total)}>
						<AnimatedNumber value={total} format={KES} locales={LOCALE} />
					</dd>
				</div>
			</dl>
			<div className="billing-seats__meter" aria-hidden="true">
				{Array.from({ length: seats }, (_, i) => (
					<span key={i} data-used={i < used ? "" : undefined} />
				))}
			</div>
			<section className="billing-seats__activity" aria-label="Team activity">
				<div className="billing-card__row">
					<span>Team activity</span>
					<span className="billing-card__meta">
						{remaining === 0 ? "All seats in use" : `${remaining} available`}
					</span>
				</div>
				<ul>
					{activity.map(({ email, entry }) => (
						<li key={email}>
							<span aria-hidden="true" className="billing-seats__avatar">
								{email[0]?.toUpperCase()}
							</span>
							<span className="billing-seats__email">{email}</span>
							<Badge variant="secondary" data-state={entry}>
								{entry === "joined"
									? "Joined"
									: entry === "waiting"
										? "Waiting"
										: "Invited"}
							</Badge>
						</li>
					))}
				</ul>
			</section>
			<div className="billing-seats__notice" aria-live="polite">
				{state.hint ? (
					<>
						<strong>All seats are in use</strong>
						<span>Remove a member before reducing seats.</span>
					</>
				) : adding ? (
					<>
						<strong>Adding a seat…</strong>
						<span>Updating your next invoice.</span>
					</>
				) : slot === "added" ? (
					<>
						<strong>Seat added</strong>
						<span>
							{state.joined === null
								? "The new seat is ready to use."
								: POOL[state.joined] + " joined the team."}
						</span>
					</>
				) : (slot === "prompt" || slot === "pressed") &&
				  state.asking !== null ? (
					<>
						<div>
							<strong>Team is full</strong>
							<span>{POOL[state.asking]} is waiting.</span>
						</div>
						<Button
							data-pressed={slot === "pressed" ? "" : undefined}
							onClick={() => press("add-seat")}
						>
							<PlusIcon />
							Add seat
						</Button>
					</>
				) : (
					<>
						<strong>Next invoice · {RENEWS}</strong>
						<span>
							{seats} seats × {SEAT_PRICE_LABEL}. No charge today.
						</span>
					</>
				)}
			</div>
			<footer className="billing-card__foot">
				<div>
					<span>{SEAT_PRICE_LABEL} per seat</span>
					<span className="billing-card__meta">Renews {RENEWS}</span>
				</div>
				<span
					className="billing-seats__stepper"
					role="group"
					aria-label="Seats"
				>
					<Button
						variant="outline"
						size="icon"
						aria-label="Remove a seat"
						disabled={adding || slot === "pressed"}
						onClick={() => press("remove-seat")}
					>
						<MinusIcon />
					</Button>
					<span>{seats}</span>
					<Button
						size="icon"
						aria-label="Add a seat"
						disabled={adding || slot === "pressed" || seats >= MAX_SEATS}
						onClick={() => press("add-seat")}
					>
						<PlusIcon />
					</Button>
				</span>
			</footer>
		</div>
	);
}
