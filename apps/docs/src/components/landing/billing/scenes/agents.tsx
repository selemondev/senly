"use client";

import { AnimatedNumber } from "@senly/react";
import {
	ArrowRightIcon,
	ArrowUpIcon,
	BedDoubleIcon,
	CheckIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	FileTextIcon,
	PauseIcon,
	PlaneIcon,
	PlayIcon,
	RotateCcwIcon,
	SearchIcon,
	StarIcon,
	TrendingDownIcon,
	XIcon,
	type LucideIcon,
} from "lucide-react";
import {
	useEffect,
	useId,
	useReducer,
	useRef,
	useState,
	type KeyboardEvent,
	type ReactNode,
} from "react";

import {
	Confirmation,
	ConfirmationAction,
	ConfirmationActions,
	ConfirmationRequest,
	ConfirmationTitle,
} from "@/components/ai-elements/confirmation";
import {
	Context,
	ContextContent,
	ContextContentBody,
	ContextContentFooter,
	ContextContentHeader,
	ContextTrigger,
	ContextUsage,
} from "@/components/ai-elements/context";
import {
	ModelSelector,
	ModelSelectorContent,
	ModelSelectorEmpty,
	ModelSelectorInput,
	ModelSelectorItem,
	ModelSelectorList,
	ModelSelectorLogo,
	ModelSelectorName,
	ModelSelectorTrigger,
} from "@/components/ai-elements/model-selector";
import {
	PromptInput,
	PromptInputBody,
	PromptInputFooter,
	PromptInputSubmit,
	PromptInputTextarea,
} from "@/components/ai-elements/prompt-input";
import { Suggestion, Suggestions } from "@/components/ai-elements/suggestion";
import type { ToolState } from "@/components/ai-elements/types";

import { usePrefersReducedMotion } from "../../kit/use-playback";
import { MODEL_LOGOS } from "./model-logos";
import { cssVars, KES, KES_CENTS, LOCALE, type SceneProps } from "./scene-kit";

import "./agents.css";

type Fare = {
	depart: string;
	arrive: string;
	duration: string;
	stops: string;
	price: number;
	usdc: string;
	best?: boolean;
};

type Detail =
	| { kind: "fares"; route: string; fares: readonly Fare[] }
	| { kind: "trend"; note: string }
	| {
			kind: "stay";
			name: string;
			rating: string;
			nights: number;
			price: number;
			usdc: string;
	  }
	| {
			kind: "activities";
			items: readonly {
				name: string;
				date: string;
				price: number;
				usdc: string;
			}[];
	  }
	| { kind: "itinerary"; days: readonly { date: string; plan: string }[] }
	| { kind: "quote"; ref: string };

type Approval = {
	id: string;
	question: string;
	facts: readonly (readonly [string, string])[];
	amount?: number;
	label?: string;
	action: string;
	approvedTitle: string;
	approvedSummary: string;
	declinedTitle: string;
	declinedSummary: string;
};

type Step = {
	running: string;
	done: string;
	args: string;
	summary: string;
	input: number;
	output: number;
	searches?: number;
	detail?: Detail;
	approval?: Approval;
};

type Outcome = {
	booked: readonly string[];
	approved: ReadonlySet<string>;
	declined: ReadonlySet<string>;
	subtotal: number;
	markup: number;
	total: number;
};

type Script = {
	id: string;
	trip: string;
	chip: string;
	prompt: string;
	budget?: number;
	planned: readonly { id: string; amount: number }[];
	steps: readonly Step[];
	reply?: { input: number; output: number };
	answer: (outcome: Outcome) => string;
};

const SCRIPTS: readonly Script[] = [
	{
		id: "lisbon",
		trip: "#2041",
		chip: "Plan a Lisbon trip",
		prompt:
			"Plan a 4-day Lisbon trip for 2, Dec 12–16, under KES 180,000 (1,400 USDC)",
		budget: 180_000,
		planned: [
			{ id: "flights", amount: 54_800 },
			{ id: "stay", amount: 72_000 },
			{ id: "activities", amount: 16_400 },
		],
		steps: [
			{
				running: "Searching flights",
				done: "Flights found",
				args: "LHR → LIS · 2 adults · Dec 12–16",
				summary: "18 fares · best KES 54,800 (425 USDC)",
				input: 1240,
				output: 180,
				searches: 3,
				detail: {
					kind: "fares",
					route: "LHR → LIS",
					fares: [
						{
							depart: "06:10",
							arrive: "08:55",
							duration: "2h 45m",
							stops: "Direct",
							price: 61_400,
							usdc: "475 USDC",
						},
						{
							depart: "09:30",
							arrive: "12:15",
							duration: "2h 45m",
							stops: "Direct",
							price: 54_800,
							usdc: "425 USDC",
							best: true,
						},
						{
							depart: "13:15",
							arrive: "17:35",
							duration: "4h 20m",
							stops: "1 stop",
							price: 58_200,
							usdc: "450 USDC",
						},
					],
				},
			},
			{
				running: "Checking fare history",
				done: "Fare looks good",
				args: "LHR → LIS · last 30 days",
				summary: "12% under the 30-day average",
				input: 620,
				output: 90,
				searches: 1,
				detail: {
					kind: "trend",
					note: "Average KES 62,300 · today KES 54,800 (425 USDC)",
				},
			},
			{
				running: "Holding the fare",
				done: "Fare held",
				args: "KES 54,800 (425 USDC) · refundable",
				summary: "",
				input: 220,
				output: 60,
				approval: {
					id: "hold",
					question: "Hold this fare for 24 hours?",
					facts: [
						["Flights", "LHR → LIS · 09:30"],
						["Fare", "KES 54,800 (425 USDC) · refundable"],
					],
					action: "Hold fare",
					approvedTitle: "Fare held for 24h",
					approvedSummary: "KES 54,800 (425 USDC) · ref FH-7731",
					declinedTitle: "Fare not held",
					declinedSummary: "Watching the price instead",
				},
			},
			{
				running: "Searching stays",
				done: "Stay found",
				args: "Baixa + Alfama · 4 nights",
				summary: "46 stays · Boutique hotel",
				input: 1480,
				output: 210,
				searches: 4,
				detail: {
					kind: "stay",
					name: "Boutique hotel, Alfama",
					rating: "4.7",
					nights: 4,
					price: 72_000,
					usdc: "560 USDC",
				},
			},
			{
				running: "Finding activities",
				done: "Activities found",
				args: "Lisbon · Dec 13–15",
				summary: "Tram 28 food walk, Tagus sail",
				input: 760,
				output: 120,
				searches: 2,
				detail: {
					kind: "activities",
					items: [
						{
							name: "Tram 28 food walk",
							date: "Dec 13",
							price: 6_400,
							usdc: "50 USDC",
						},
						{
							name: "Tagus sunset sail",
							date: "Dec 14",
							price: 10_000,
							usdc: "78 USDC",
						},
					],
				},
			},
			{
				running: "Building the itinerary",
				done: "Itinerary ready",
				args: "4 nights · 2 travellers",
				summary: "Dec 12–16 · 2 travellers",
				input: 900,
				output: 340,
				detail: {
					kind: "itinerary",
					days: [
						{ date: "Dec 12", plan: "Arrive, Alfama walk" },
						{ date: "Dec 13", plan: "Tram 28 food walk" },
						{ date: "Dec 14", plan: "Belém, Tagus sunset sail" },
						{ date: "Dec 15", plan: "Sintra day trip" },
						{ date: "Dec 16", plan: "Fly home" },
					],
				},
			},
			{
				running: "Booking flights",
				done: "Flights booked",
				args: "2 adults · LHR → LIS",
				summary: "",
				input: 300,
				output: 70,
				approval: {
					id: "flights",
					question: "Book 2 tickets LHR → LIS?",
					facts: [
						["Dates", "Dec 12 out · Dec 16 back"],
						["Travellers", "2 adults"],
					],
					amount: 54_800,
					label: "the flights",
					action: "Approve and book",
					approvedTitle: "Flights booked",
					approvedSummary: "2 e-tickets · ref TK-5520",
					declinedTitle: "Flights not booked",
					declinedSummary: "Declined · not booked",
				},
			},
			{
				running: "Booking the stay",
				done: "Stay booked",
				args: "Boutique hotel · 4 nights",
				summary: "",
				input: 280,
				output: 60,
				approval: {
					id: "stay",
					question: "Book Boutique hotel for 4 nights?",
					facts: [
						["Stay", "Boutique hotel, Alfama"],
						["Dates", "Dec 12 – Dec 16"],
					],
					amount: 72_000,
					label: "the boutique hotel",
					action: "Approve and book",
					approvedTitle: "Stay booked",
					approvedSummary: "Boutique hotel · ref HB-88213",
					declinedTitle: "Stay not booked",
					declinedSummary: "Declined · not booked",
				},
			},
			{
				running: "Booking activities",
				done: "Activities booked",
				args: "Tram 28 food walk + Tagus sail",
				summary: "",
				input: 260,
				output: 60,
				approval: {
					id: "activities",
					question: "Book the food walk and Tagus sail?",
					facts: [
						["Tram 28 food walk", "Dec 13"],
						["Tagus sunset sail", "Dec 14"],
					],
					amount: 16_400,
					label: "both activities",
					action: "Approve and book",
					approvedTitle: "Activities booked",
					approvedSummary: "2 tickets · ref AC-3109",
					declinedTitle: "Activities dropped",
					declinedSummary: "Declined · removed from the trip",
				},
			},
			{
				running: "Preparing the quote",
				done: "Quote ready",
				args: "Bookings + agency markup",
				summary: "Q-2041 · {total}",
				input: 540,
				output: 160,
				detail: { kind: "quote", ref: "Q-2041" },
			},
			{
				running: "Sending to the client",
				done: "Sent to the client",
				args: "Quote Q-2041 + payment link",
				summary: "",
				input: 260,
				output: 90,
				approval: {
					id: "send",
					question: "Send quote Q-2041 and a payment link to the client?",
					facts: [
						["Quote", "Q-2041"],
						["Total", "{total}"],
					],
					action: "Send to client",
					approvedTitle: "Sent to the client",
					approvedSummary: "INV-2041 · payment link sent",
					declinedTitle: "Quote not sent",
					declinedSummary: "Saved as a draft",
				},
			},
		],
		answer: ({ booked, approved, markup, total }) =>
			booked.length === 0
				? approved.has("send")
					? "Nothing was booked. Quote Q-2041 went to the client, and the plan is saved until they confirm."
					: "Nothing was booked. The plan and quote Q-2041 are saved for when the client is ready."
				: "Booked " +
					listOf(booked) +
					" for Dec 12–16. Your margin is " +
					moneyWithUsdc(markup) +
					(approved.has("send")
						? ", and the client has a payment link for " +
							moneyWithUsdc(total) +
							"."
						: ". The quote is saved as a draft."),
	},
	{
		id: "rebook",
		trip: "#2033",
		chip: "Find a cheaper flight",
		prompt: "Find a cheaper flight for trip #2033",
		planned: [],
		steps: [
			{
				running: "Searching flights",
				done: "Flights found",
				args: "Trip #2033 · 2 adults",
				summary: "22 fares · best KES 48,200 (375 USDC)",
				input: 1180,
				output: 170,
				searches: 3,
				detail: {
					kind: "fares",
					route: "LHR → AMS",
					fares: [
						{
							depart: "07:05",
							arrive: "08:20",
							duration: "1h 15m",
							stops: "Direct",
							price: 48_200,
							usdc: "375 USDC",
							best: true,
						},
						{
							depart: "11:40",
							arrive: "12:55",
							duration: "1h 15m",
							stops: "Direct",
							price: 51_900,
							usdc: "405 USDC",
						},
						{
							depart: "17:30",
							arrive: "20:10",
							duration: "2h 40m",
							stops: "1 stop",
							price: 49_800,
							usdc: "385 USDC",
						},
					],
				},
			},
			{
				running: "Comparing with the booked fare",
				done: "Cheaper fare found",
				args: "Booked fare KES 57,800 (450 USDC)",
				summary: "Saves KES 9,600 (75 USDC)",
				input: 600,
				output: 90,
				searches: 1,
				detail: {
					kind: "trend",
					note: "Today's fare is KES 9,600 (75 USDC) below the booked one",
				},
			},
			{
				running: "Rebooking flights",
				done: "Flights rebooked",
				args: "Trip #2033 · 2 adults",
				summary: "",
				input: 320,
				output: 80,
				approval: {
					id: "rebook",
					question: "Rebook trip #2033 on the cheaper fare?",
					facts: [
						["New fare", "07:05 · direct"],
						["Saving", "KES 9,600 (75 USDC)"],
					],
					amount: 48_200,
					label: "the cheaper fare",
					action: "Approve and rebook",
					approvedTitle: "Flights rebooked",
					approvedSummary: "2 e-tickets reissued · ref TK-6118",
					declinedTitle: "Original tickets kept",
					declinedSummary: "Declined · nothing charged",
				},
			},
		],
		answer: ({ approved }) =>
			approved.has("rebook")
				? "Rebooked trip #2033 and saved KES 9,600 (75 USDC). The client's itinerary is updated."
				: "Kept the original tickets on trip #2033. Nothing was charged.",
	},
	{
		id: "tahoe",
		trip: "#2052",
		chip: "Quote a Tahoe weekend",
		prompt: "Quote a Lake Tahoe weekend for 6",
		planned: [
			{ id: "stay", amount: 96_000 },
			{ id: "activities", amount: 27_000 },
		],
		steps: [
			{
				running: "Searching stays",
				done: "Stay found",
				args: "Lake Tahoe · 2 nights · 6 guests",
				summary: "31 stays · Lakeside cabin",
				input: 1320,
				output: 190,
				searches: 3,
				detail: {
					kind: "stay",
					name: "Lakeside cabin, Tahoe",
					rating: "4.6",
					nights: 2,
					price: 96_000,
					usdc: "745 USDC",
				},
			},
			{
				running: "Finding activities",
				done: "Activities found",
				args: "Lake Tahoe · Sat–Sun",
				summary: "Kayak tour, cycling",
				input: 700,
				output: 110,
				searches: 2,
				detail: {
					kind: "activities",
					items: [
						{
							name: "Kayak tour",
							date: "Sat",
							price: 15_000,
							usdc: "116 USDC",
						},
						{
							name: "Guided cycling",
							date: "Sun",
							price: 12_000,
							usdc: "93 USDC",
						},
					],
				},
			},
			{
				running: "Preparing the quote",
				done: "Quote ready",
				args: "Cabin + activities · 6 guests",
				summary: "Q-2052 · {total}",
				input: 520,
				output: 150,
				detail: { kind: "quote", ref: "Q-2052" },
			},
		],
		answer: ({ total }) =>
			"Quote Q-2052 is ready: " +
			moneyWithUsdc(total) +
			" for six, with a lakeside cabin, a kayak tour and cycling. Nothing is booked until the client accepts.",
	},
	{
		id: "other",
		trip: "#2060",
		chip: "Something else",
		prompt: "",
		planned: [],
		steps: [],
		reply: { input: 420, output: 60 },
		answer: () =>
			"This demo includes three sample trips. Pick one to see it work.",
	},
];

const OTHER_SCRIPT = SCRIPTS.length - 1;

type ModelSpec = {
	id: string;
	name: string;
	provider: keyof typeof MODEL_LOGOS;
	vendor: string;
	description: string;
	input: number;
	output: number;
	meters: Record<
		"Intelligence" | "Speed" | "Context" | "Cost",
		{ value: number; good: boolean }
	>;
};

const MODELS = [
	{
		id: "sonnet",
		name: "Claude Sonnet 5.5",
		provider: "anthropic",
		vendor: "Anthropic",
		description: "Balanced and dependable for multi-step agent work.",
		input: 0.6,
		output: 3,
		meters: {
			Intelligence: { value: 8, good: true },
			Speed: { value: 7, good: true },
			Context: { value: 7, good: true },
			Cost: { value: 5, good: false },
		},
	},
	{
		id: "opus",
		name: "Claude Opus 5.5",
		provider: "anthropic",
		vendor: "Anthropic",
		description: "The deepest reasoning, for the hardest questions.",
		input: 3,
		output: 15,
		meters: {
			Intelligence: { value: 10, good: true },
			Speed: { value: 4, good: false },
			Context: { value: 7, good: true },
			Cost: { value: 10, good: false },
		},
	},
	{
		id: "luna",
		name: "GPT-6 Luna",
		provider: "openai",
		vendor: "OpenAI",
		description: "Fast and inexpensive for everyday lookups.",
		input: 0.5,
		output: 2,
		meters: {
			Intelligence: { value: 7, good: true },
			Speed: { value: 8, good: true },
			Context: { value: 6, good: true },
			Cost: { value: 3, good: true },
		},
	},
	{
		id: "flash",
		name: "Gemini 3.8 Flash",
		provider: "google",
		vendor: "Google",
		description: "The quickest replies and the largest context window.",
		input: 0.15,
		output: 0.6,
		meters: {
			Intelligence: { value: 6, good: false },
			Speed: { value: 10, good: true },
			Context: { value: 10, good: true },
			Cost: { value: 1, good: true },
		},
	},
	{
		id: "grok",
		name: "Grok 4.7",
		provider: "xai",
		vendor: "xAI",
		description: "Fast answers that read long documents in one pass.",
		input: 0.4,
		output: 1.6,
		meters: {
			Intelligence: { value: 7, good: true },
			Speed: { value: 8, good: true },
			Context: { value: 9, good: true },
			Cost: { value: 3, good: true },
		},
	},
] as const satisfies readonly ModelSpec[];

type Model = (typeof MODELS)[number];

const REASONING = [
	{ id: "low", label: "Low", factor: 0.8 },
	{ id: "medium", label: "Medium", factor: 1 },
	{ id: "high", label: "High", factor: 1.5 },
] as const;

type Reasoning = (typeof REASONING)[number];

const SEARCH_FEE = 15;
const USDC_RATE = 129;
const PER_BOOKING_LIMIT = 200_000;
const MARKUP = 0.1075;
const CONTEXT_WINDOW = 200_000;
const PLAN_ENTER_MS = 1300;
const REST_MS = 750;
const AUTO_APPROVE_MS = 2200;
const PRESS_MS = 200;
const ANSWER_MS = 700;
const DONE_HOLD_MS = 3600;

type Decision = "approved" | "declined";

type Run = {
	script: number;
	phase: "idle" | "running" | "approval" | "answer" | "done" | "stopped";
	shown: number;
	resting: boolean;
	decisions: readonly (Decision | undefined)[];
};

type Action =
	| { type: "start"; script: number }
	| { type: "finish"; script: number }
	| { type: "tick" }
	| { type: "wake" }
	| { type: "decide"; decision: Decision }
	| { type: "answer" }
	| { type: "reset"; script: number }
	| { type: "stop" };

function finished(script: number): Run {
	const steps = SCRIPTS[script]!.steps;
	return {
		script,
		phase: "done",
		shown: steps.length,
		resting: false,
		decisions: steps.map((step) => (step.approval ? "approved" : undefined)),
	};
}

function reduce(run: Run, action: Action): Run {
	switch (action.type) {
		case "start":
			return {
				script: action.script,
				phase: "running",
				shown: 0,
				resting: true,
				decisions: [],
			};
		case "finish":
			return finished(action.script);
		case "tick": {
			if (run.phase !== "running" || run.resting) return run;
			const steps = SCRIPTS[run.script]!.steps;
			if (run.shown >= steps.length) return { ...run, phase: "answer" };
			const shown = run.shown + 1;
			return steps[shown - 1]!.approval
				? { ...run, shown, phase: "approval" }
				: { ...run, shown, resting: true };
		}
		case "wake": {
			if (run.phase !== "running" || !run.resting) return run;
			const steps = SCRIPTS[run.script]!.steps;
			return run.shown >= steps.length
				? { ...run, resting: false, phase: "answer" }
				: { ...run, resting: false };
		}
		case "decide": {
			if (run.phase !== "approval") return run;
			const decisions = [...run.decisions];
			decisions[run.shown - 1] = action.decision;
			return { ...run, decisions, phase: "running", resting: true };
		}
		case "answer":
			return run.phase === "answer" ? { ...run, phase: "done" } : run;
		case "reset":
			return {
				script: action.script,
				phase: "idle",
				shown: 0,
				resting: false,
				decisions: [],
			};
		case "stop":
			return run.phase === "running" ||
				run.phase === "approval" ||
				run.phase === "answer"
				? {
						...run,
						phase: "stopped",
						resting: false,
					}
				: run;
	}
}

function stepMs(step: Step) {
	if (step.searches) return 2600 + Math.min(step.searches, 6) * 120;
	if (step.approval) return 2000;
	return step.detail ? 2600 : 2200;
}

function scriptFor(text: string) {
	const value = text.toLowerCase();
	if (/cheap|flight|rebook|fare|2033/.test(value)) return 1;
	if (/quote|tahoe|weekend|group/.test(value)) return 2;
	if (/lisbon|trip|plan/.test(value)) return 0;
	return OTHER_SCRIPT;
}

function costOf(
	step: { input: number; output: number; searches?: number },
	model: Model,
) {
	return (
		(step.input / 1000) * model.input +
		(step.output / 1000) * model.output +
		(step.searches ?? 0) * SEARCH_FEE
	);
}

function money(value: number) {
	return "KES " + value.toLocaleString(LOCALE);
}

function usdc(value: number) {
	return Math.round(value / USDC_RATE).toLocaleString(LOCALE) + " USDC";
}

function moneyWithUsdc(value: number) {
	return money(value) + " (" + usdc(value) + ")";
}

function listOf(items: readonly string[]) {
	if (items.length <= 1) return items.join("");
	return items.slice(0, -1).join(", ") + " and " + items.at(-1);
}

function outcomeOf(script: Script, decisions: Run["decisions"]): Outcome {
	const approved = new Set<string>();
	const declined = new Set<string>();
	const booked: string[] = [];
	script.steps.forEach((step, index) => {
		const approval = step.approval;
		if (!approval) return;
		if (decisions[index] === "declined") declined.add(approval.id);
		if (decisions[index] === "approved") {
			approved.add(approval.id);
			if (approval.amount && approval.label) booked.push(approval.label);
		}
	});
	const subtotal = script.planned
		.filter((item) => !declined.has(item.id))
		.reduce((sum, item) => sum + item.amount, 0);
	const markup = Math.round((subtotal * MARKUP) / 100) * 100;
	return {
		booked,
		approved,
		declined,
		subtotal,
		markup,
		total: subtotal + markup,
	};
}

function fill(text: string, outcome: Outcome) {
	return text
		.replace("{total}", moneyWithUsdc(outcome.total))
		.replace("{subtotal}", moneyWithUsdc(outcome.subtotal))
		.replace("{markup}", moneyWithUsdc(outcome.markup));
}

function StepDetail({ detail, outcome }: { detail: Detail; outcome: Outcome }) {
	switch (detail.kind) {
		case "fares":
			return (
				<ul
					className="billing-agent__fares"
					aria-label={"Fares " + detail.route}
				>
					{detail.fares.map((fare) => (
						<li
							key={fare.depart}
							className="billing-agent__fare"
							data-best={fare.best ? "" : undefined}
						>
							<span className="billing-agent__carrier" aria-hidden="true">
								<PlaneIcon className="size-3.5" />
							</span>
							<span className="billing-agent__fare-times">
								<span className="billing-agent__fare-main billing-agent__num">
									{fare.depart} → {fare.arrive}
								</span>
								<span className="billing-agent__meta">
									{fare.duration} · {fare.stops}
								</span>
							</span>
							<span className="billing-agent__fare-price">
								{fare.best ? (
									<span className="billing-agent__best">Best value</span>
								) : null}
								<span className="billing-agent__fare-amount billing-agent__num">
									{money(fare.price)}
								</span>
								<span className="billing-agent__meta billing-agent__num">
									{fare.usdc}
								</span>
							</span>
						</li>
					))}
				</ul>
			);
		case "trend":
			return (
				<div className="billing-agent__trend">
					<svg viewBox="0 0 120 28" aria-hidden="true">
						<polygon
							points="0,10 15,8 30,12 45,6 60,9 75,14 90,17 105,20 120,22 120,28 0,28"
							fill="currentColor"
							fillOpacity="0.08"
						/>
						<polyline
							points="0,10 15,8 30,12 45,6 60,9 75,14 90,17 105,20 120,22"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeLinejoin="round"
							strokeLinecap="round"
						/>
						<circle
							cx="120"
							cy="22"
							r="2.75"
							className="billing-agent__trend-dot"
						/>
					</svg>
					<span className="billing-agent__trend-note">{detail.note}</span>
				</div>
			);
		case "stay":
			return (
				<div className="billing-agent__stay">
					<span className="billing-agent__carrier" aria-hidden="true">
						<BedDoubleIcon className="size-3.5" />
					</span>
					<span className="billing-agent__fare-times">
						<span className="billing-agent__fare-main">{detail.name}</span>
						<span className="billing-agent__meta billing-agent__rating">
							<StarIcon className="size-3" aria-hidden="true" />
							{detail.rating} · {detail.nights} nights
						</span>
					</span>
					<span className="billing-agent__fare-price">
						<span className="billing-agent__fare-amount billing-agent__num">
							{money(detail.price)}
						</span>
						<span className="billing-agent__meta billing-agent__num">
							{detail.usdc}
						</span>
					</span>
				</div>
			);
		case "activities":
			return (
				<ul className="billing-agent__lines">
					{detail.items.map((item) => (
						<li key={item.name} className="billing-agent__line">
							<span className="billing-agent__fare-times">
								<span className="billing-agent__fare-main">{item.name}</span>
								<span className="billing-agent__meta">{item.date}</span>
							</span>
							<span className="billing-agent__fare-price">
								<span className="billing-agent__fare-amount billing-agent__num">
									{money(item.price)}
								</span>
								<span className="billing-agent__meta billing-agent__num">
									{item.usdc}
								</span>
							</span>
						</li>
					))}
				</ul>
			);
		case "itinerary":
			return (
				<ol className="billing-agent__days">
					{detail.days.map((day) => (
						<li key={day.date}>
							<span className="billing-agent__chip-date billing-agent__num">
								{day.date}
							</span>
							<span>{day.plan}</span>
						</li>
					))}
				</ol>
			);
		case "quote":
			return (
				<dl className="billing-agent__quote">
					<div>
						<dt>Subtotal</dt>
						<dd className="billing-agent__quote-val billing-agent__num">
							<AnimatedNumber
								value={outcome.subtotal}
								format={KES}
								locales={LOCALE}
							/>
							<span className="billing-agent__quote-sub">
								{usdc(outcome.subtotal)}
							</span>
						</dd>
					</div>
					<div>
						<dt>Agency markup</dt>
						<dd className="billing-agent__quote-val billing-agent__num">
							<AnimatedNumber
								value={outcome.markup}
								format={KES}
								locales={LOCALE}
							/>
							<span className="billing-agent__quote-sub">
								{usdc(outcome.markup)}
							</span>
						</dd>
					</div>
					<div data-total="">
						<dt>Total for the client</dt>
						<dd className="billing-agent__quote-val billing-agent__num">
							<AnimatedNumber
								value={outcome.total}
								format={KES}
								locales={LOCALE}
							/>
							<span className="billing-agent__quote-sub">
								{usdc(outcome.total)}
							</span>
						</dd>
					</div>
				</dl>
			);
	}
}

function ModelMark({ model }: { model: Model }) {
	const logo = MODEL_LOGOS[model.provider];
	return (
		<svg
			className="billing-agent__model-mark"
			viewBox={logo.viewBox}
			width="16"
			height="16"
			aria-hidden="true"
		>
			<path d={logo.d} fill={logo.color} />
		</svg>
	);
}

function ModelPicker({
	model,
	reasoning,
	onModel,
	onReasoning,
}: {
	model: Model;
	reasoning: Reasoning;
	onModel: (model: Model) => void;
	onReasoning: (reasoning: Reasoning) => void;
}) {
	const baseId = useId();
	const listId = baseId + "-list";
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [highlight, setHighlight] = useState<Model["id"]>(model.id);

	const matches = MODELS.filter((item) =>
		(item.name + " " + item.vendor + " " + item.description)
			.toLowerCase()
			.includes(query.trim().toLowerCase()),
	);
	const shown =
		matches.find((item) => item.id === highlight) ?? matches[0] ?? model;

	const choose = (next: Model) => {
		onModel(next);
		setOpen(false);
	};

	const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
		const index = matches.findIndex((item) => item.id === shown.id);
		const target =
			event.key === "ArrowDown"
				? index + 1
				: event.key === "ArrowUp"
					? index - 1
					: event.key === "Home"
						? 0
						: event.key === "End"
							? matches.length - 1
							: null;
		if (target !== null) {
			event.preventDefault();
			const next = matches[Math.max(0, Math.min(target, matches.length - 1))];
			if (next) setHighlight(next.id);
		} else if (event.key === "Enter") {
			event.preventDefault();
			if (matches.length > 0) choose(shown);
		}
	};

	const onReasoningKey = (event: KeyboardEvent<HTMLDivElement>) => {
		const step =
			event.key === "ArrowRight" || event.key === "ArrowDown"
				? 1
				: event.key === "ArrowLeft" || event.key === "ArrowUp"
					? -1
					: 0;
		if (step === 0) return;
		event.preventDefault();
		const index = REASONING.findIndex((item) => item.id === reasoning.id);
		const next =
			REASONING[(index + step + REASONING.length) % REASONING.length]!;
		onReasoning(next);
		event.currentTarget
			.querySelector<HTMLElement>('[data-reasoning="' + next.id + '"]')
			?.focus();
	};

	return (
		<ModelSelector
			open={open}
			onOpenChange={(next) => {
				if (next) {
					setQuery("");
					setHighlight(model.id);
				}
				setOpen(next);
			}}
		>
			<ModelSelectorTrigger
				className="billing-agent__picker-trigger"
				aria-label={
					"Model: " + model.name + ", " + reasoning.label + " reasoning"
				}
			>
				<ModelMark model={model} />
				<span className="billing-agent__picker-label">{model.name}</span>
				<ChevronDownIcon className="size-3 text-muted-foreground" />
			</ModelSelectorTrigger>
			<ModelSelectorContent
				className="billing-agent-popover billing-agent-picker"
				data-theme="light"
				side="top"
				align="start"
				title="Choose a model"
			>
				<div className="billing-agent__models">
					<span className="billing-agent__search">
						<SearchIcon className="size-3.5" aria-hidden="true" />
						<ModelSelectorInput
							aria-label="Search models"
							aria-expanded={open}
							aria-controls={listId}
							aria-autocomplete="list"
							aria-activedescendant={
								matches.length > 0 ? baseId + "-" + shown.id : undefined
							}
							placeholder="Search models…"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							onKeyDown={onSearchKey}
						/>
					</span>
					<ModelSelectorList id={listId} aria-label="Models">
						{matches.map((item) => (
							<ModelSelectorItem
								key={item.id}
								id={baseId + "-" + item.id}
								selected={item.id === model.id}
								highlighted={item.id === shown.id}
								onPointerEnter={() => setHighlight(item.id)}
								onClick={() => choose(item)}
							>
								<ModelSelectorLogo
									logo={<ModelMark model={item} />}
									className="border-0"
								/>
								<ModelSelectorName>{item.name}</ModelSelectorName>
								{item.id === model.id ? (
									<CheckIcon
										className="billing-agent__option-check"
										strokeWidth={2.5}
										aria-hidden="true"
									/>
								) : null}
								<span className="billing-agent__meta billing-agent__num">
									{item.input.toFixed(2)} / {item.output.toFixed(2)}
								</span>
							</ModelSelectorItem>
						))}
						{matches.length === 0 ? (
							<ModelSelectorEmpty>No models match</ModelSelectorEmpty>
						) : null}
					</ModelSelectorList>
					<p className="billing-agent__option-note">
						KES per 1K tokens · input / output
					</p>
				</div>
				<div className="billing-agent__detail">
					<div className="billing-agent__detail-head">
						<ModelMark model={shown} />
						<span className="billing-agent__option-text">
							<span className="billing-agent__option-name">{shown.name}</span>
							<span className="billing-agent__meta">{shown.vendor}</span>
						</span>
					</div>
					<p className="billing-agent__detail-text">{shown.description}</p>
					<dl className="billing-agent__meters">
						{Object.entries(shown.meters).map(([label, meter]) => (
							<div key={label} className="billing-agent__meter">
								<dt>{label}</dt>
								<dd
									aria-label={meter.value + " of 10"}
									data-tone={meter.good ? "good" : "trade"}
								>
									{Array.from({ length: 10 }, (_, index) => (
										<span
											key={index}
											data-on={index < meter.value ? "" : undefined}
										/>
									))}
								</dd>
							</div>
						))}
					</dl>
					<div className="billing-agent__config">
						<span className="billing-agent__eyebrow" id={baseId + "-reasoning"}>
							Reasoning
						</span>
						<div
							role="radiogroup"
							aria-labelledby={baseId + "-reasoning"}
							className="billing-agent__segments"
							onKeyDown={onReasoningKey}
						>
							{REASONING.map((item) => (
								<button
									key={item.id}
									type="button"
									role="radio"
									aria-checked={item.id === reasoning.id}
									tabIndex={item.id === reasoning.id ? 0 : -1}
									data-reasoning={item.id}
									onClick={() => onReasoning(item)}
								>
									{item.label}
								</button>
							))}
						</div>
					</div>
				</div>
			</ModelSelectorContent>
		</ModelSelector>
	);
}

function StatusCircle({ state }: { state: ToolState }) {
	return (
		<span
			className="billing-agent__circle"
			data-state={state}
			aria-hidden="true"
		>
			<svg className="billing-agent__circle-spin" viewBox="0 0 16 16">
				<path
					d="M8 2a6 6 0 0 1 6 6"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.75"
					strokeLinecap="round"
				/>
			</svg>
			<CheckIcon className="billing-agent__circle-check" strokeWidth={3} />
			<XIcon className="billing-agent__circle-x" strokeWidth={2.5} />
		</span>
	);
}

function Reveal({ open, children }: { open: boolean; children: ReactNode }) {
	return (
		<div
			className="billing-agent__reveal"
			data-open={open ? "" : undefined}
			inert={!open}
		>
			<div>{children}</div>
		</div>
	);
}

const SWAP_MS = 300;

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
		<span className="billing-agent__swap">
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

function typingDelay(index: number, char: string) {
	return 45 + ((index * 7) % 5) * 3 + (char === " " ? 25 : 0);
}

function clock(seconds: number) {
	return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

type Typing = {
	text: string;
	script: number;
	length: number;
	pressed: boolean;
};

const PILLS: Record<ToolState, string> = {
	"input-streaming": "Planned",
	"input-available": "Running",
	"approval-requested": "Needs you",
	"approval-responded": "Approved",
	"output-available": "Done",
	"output-error": "Error",
	"output-denied": "Skipped",
};

function ideaIcon(id: string): LucideIcon {
	if (id === "rebook") return TrendingDownIcon;
	if (id === "tahoe") return FileTextIcon;
	return PlaneIcon;
}

function ideaNote(script: Script) {
	const approvals = script.steps.filter((step) => step.approval).length;
	if (approvals === 0) return "Quote only";
	return approvals + (approvals === 1 ? " approval" : " approvals");
}

export function AgentsScene({ active, onDone }: SceneProps) {
	const reduced = usePrefersReducedMotion();
	const listRef = useRef<HTMLDivElement>(null);
	const [run, dispatch] = useReducer(reduce, 0, finished);
	const [touched, setTouched] = useState(false);
	const [draft, setDraft] = useState("");
	const [prompt, setPrompt] = useState(SCRIPTS[0]!.prompt);
	const [typing, setTyping] = useState<Typing | null>(null);
	const [model, setModel] = useState<Model>(MODELS[0]);
	const [reasoning, setReasoning] = useState<Reasoning>(REASONING[1]);
	const [trace, setTrace] = useState<number | null>(null);
	const [toggled, setToggled] = useState<ReadonlyMap<number, boolean>>(
		new Map(),
	);
	const [pressing, setPressing] = useState(false);
	const [paused, setPaused] = useState(false);
	const [approveAll, setApproveAll] = useState(false);
	const [elapsed, setElapsed] = useState(0);
	const [runCount, setRunCount] = useState(0);
	const autoStarted = useRef(false);
	const reported = useRef(false);
	const onDoneRef = useRef(onDone);
	const autoplay = active && !touched && !reduced;

	const send = (text: string, script: number) => {
		setTyping(null);
		setDraft("");
		setPrompt(text);
		setToggled(new Map());
		setPaused(false);
		setApproveAll(false);
		setElapsed(0);
		setRunCount((count) => count + 1);
		dispatch({ type: "start", script });
	};

	const begin = (text: string) => {
		const script = scriptFor(text);
		if (reduced) {
			send(text, script);
			return;
		}
		dispatch({ type: "reset", script });
		setDraft("");
		setElapsed(0);
		setTyping({ text, script, length: 0, pressed: false });
	};

	useEffect(() => {
		onDoneRef.current = onDone;
	});

	useEffect(() => {
		if (!autoplay || (autoStarted.current && !reported.current)) return;
		autoStarted.current = true;
		reported.current = false;
		begin(SCRIPTS[0]!.prompt);
	}, [autoplay]);

	useEffect(() => {
		if (
			!autoplay ||
			!autoStarted.current ||
			reported.current ||
			run.phase !== "done"
		)
			return;
		const timer = window.setTimeout(() => {
			reported.current = true;
			onDoneRef.current?.();
		}, DONE_HOLD_MS);
		return () => window.clearTimeout(timer);
	}, [autoplay, run.phase]);

	useEffect(() => {
		if (!typing || !active) return;
		if (typing.length < typing.text.length) {
			const timer = window.setTimeout(
				() => setTyping({ ...typing, length: typing.length + 1 }),
				typingDelay(typing.length, typing.text[typing.length] ?? ""),
			);
			return () => window.clearTimeout(timer);
		}
		const timer = window.setTimeout(
			() =>
				typing.pressed
					? send(typing.text, typing.script)
					: setTyping({ ...typing, pressed: true }),
			typing.pressed ? 400 : 500,
		);
		return () => window.clearTimeout(timer);
	}, [active, typing]);

	const working =
		run.phase === "running" ||
		run.phase === "answer" ||
		run.phase === "approval";

	useEffect(() => {
		if (!working || paused || !active) return;
		const timer = window.setInterval(
			() => setElapsed((value) => value + 1),
			1000,
		);
		return () => window.clearInterval(timer);
	}, [active, working, paused]);

	useEffect(() => {
		if (paused || !active) return;
		if (run.phase === "running") {
			const step = SCRIPTS[run.script]!.steps[run.shown];
			const wait = run.resting
				? run.shown === 0
					? PLAN_ENTER_MS
					: REST_MS
				: step
					? stepMs(step)
					: 0;
			const timer = window.setTimeout(
				() => dispatch({ type: run.resting ? "wake" : "tick" }),
				reduced ? 0 : wait,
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
		if (run.phase === "approval" && (autoplay || approveAll)) {
			const wait = approveAll ? 700 : AUTO_APPROVE_MS;
			const press = window.setTimeout(() => setPressing(true), wait);
			const approve = window.setTimeout(() => {
				setPressing(false);
				dispatch({ type: "decide", decision: "approved" });
			}, wait + PRESS_MS);
			return () => {
				window.clearTimeout(press);
				window.clearTimeout(approve);
				setPressing(false);
			};
		}
	}, [
		active,
		approveAll,
		autoplay,
		paused,
		reduced,
		run.phase,
		run.resting,
		run.script,
		run.shown,
	]);

	const script = SCRIPTS[run.script]!;
	const steps = script.steps.map((step) => ({
		...step,
		output: Math.round(step.output * reasoning.factor),
	}));
	const outcome = outcomeOf(script, run.decisions);
	const done = steps.slice(0, run.shown);
	const reply = run.phase === "done" ? script.reply : undefined;
	const totals = done.reduce(
		(sum, step) => ({
			input: sum.input + step.input,
			output: sum.output + step.output,
			searches: sum.searches + (step.searches ?? 0),
		}),
		{ input: reply?.input ?? 0, output: reply?.output ?? 0, searches: 0 },
	);
	const booked = steps.reduce(
		(sum, step, index) =>
			run.decisions[index] === "approved"
				? sum + (step.approval?.amount ?? 0)
				: sum,
		0,
	);
	const approvalCount = steps.filter((step) => step.approval).length;
	const decidedCount = run.decisions.filter(Boolean).length;
	const busy = typing !== null || working;
	const lastDetail = done.reduce(
		(last, step, index) => (step.detail ? index : last),
		-1,
	);
	const activeIndex =
		run.phase === "running"
			? run.resting
				? run.shown - 1
				: run.shown
			: run.phase === "approval"
				? run.shown - 1
				: -1;
	const composerText = typing ? typing.text.slice(0, typing.length) : draft;
	const finishedRun = run.phase === "done" || run.phase === "stopped";
	const usageKey = run.phase === "idle" ? "idle" : runCount;

	const stateOf = (index: number): ToolState => {
		if (
			index > run.shown ||
			(index === run.shown && (run.phase !== "running" || run.resting))
		)
			return "input-streaming";
		if (index === run.shown) return "input-available";
		const step = steps[index]!;
		if (!step.approval) return "output-available";
		const decision = run.decisions[index];
		if (decision === undefined)
			return run.phase === "stopped" ? "input-streaming" : "approval-requested";
		return decision === "approved" ? "approval-responded" : "output-denied";
	};

	const status =
		run.phase === "approval"
			? {
					label: decidedCount + " of " + approvalCount + " decided",
					tone: "warning",
				}
			: run.phase === "running"
				? {
						label: paused
							? "Paused"
							: run.shown === 0 && run.resting
								? "Planning"
								: (steps[run.shown]?.running ?? "Wrapping up"),
						tone: paused ? "neutral" : "running",
					}
				: run.phase === "answer"
					? { label: "Wrapping up", tone: "running" }
					: run.phase === "done"
						? { label: "Done", tone: "success" }
						: run.phase === "stopped"
							? { label: "Stopped", tone: "neutral" }
							: { label: "Listening", tone: "neutral" };

	useEffect(() => {
		const list = listRef.current;
		if (!list) return;
		const settledShift = (reveals: Iterable<HTMLElement>) => {
			let shift = 0;
			for (const reveal of reveals) {
				const settled = reveal.hasAttribute("data-open")
					? (reveal.firstElementChild?.scrollHeight ?? 0)
					: 0;
				shift += reveal.getBoundingClientRect().height - settled;
			}
			return shift;
		};
		const timer = window.setTimeout(
			() => {
				const reveals = [
					...list.querySelectorAll<HTMLElement>(".billing-agent__reveal"),
				];
				const row = list.querySelector<HTMLElement>("[data-active]");
				let target: number;
				if (finishedRun) {
					target = list.scrollHeight - list.clientHeight;
				} else if (row) {
					const above = reveals.filter(
						(reveal) =>
							!row.contains(reveal) &&
							row.compareDocumentPosition(reveal) &
								Node.DOCUMENT_POSITION_PRECEDING,
					);
					const own = reveals.filter((reveal) => row.contains(reveal));
					const top = row.offsetTop - settledShift(above) - 12;
					const bottom =
						top + row.offsetHeight - settledShift(own) + 24 - list.clientHeight;
					target =
						list.scrollTop > top
							? top
							: list.scrollTop < bottom
								? bottom
								: list.scrollTop;
				} else {
					return;
				}
				list.scrollTo({
					top: Math.max(0, target),
					behavior: reduced ? "auto" : "smooth",
				});
			},
			finishedRun ? 480 : 120,
		);
		return () => window.clearTimeout(timer);
	}, [finishedRun, reduced, run.phase, run.resting, run.shown]);

	const decide = (decision: Decision) => {
		setTouched(true);
		dispatch({ type: "decide", decision });
	};

	const answer =
		run.phase === "stopped"
			? "Stopped. Anything you already approved stays booked."
			: script.answer(outcome);

	return (
		<div
			className="billing-scene billing-agent"
			data-scene="agents"
			data-phase={run.phase}
			data-paused={paused ? "" : undefined}
		>
			<header className="billing-agent__head">
				<span className="billing-agent__who">
					<span className="billing-agent__title">Travel desk</span>
					<span className="billing-agent__tag">Trip {script.trip}</span>
				</span>
				<span
					className="billing-agent__status"
					data-tone={status.tone}
					role="status"
				>
					<Swap text={status.label} />
					<span className="billing-agent__live" aria-hidden="true" />
				</span>
			</header>
			<span
				className="billing-agent__progress"
				data-tone={status.tone}
				aria-hidden="true"
			>
				<span
					style={cssVars({
						"--fill":
							run.phase === "idle" || steps.length === 0
								? run.phase === "done"
									? 1
									: 0
								: run.shown / steps.length,
					})}
				/>
			</span>

			<div className="billing-agent__panel">
				<div className="billing-agent__scroll scrollbar-subtle" ref={listRef}>
					{run.phase === "idle" ? (
						<div className="billing-agent__start billing-agent__enter">
							<p className="billing-agent__start-title">Where to next?</p>
							<p className="billing-agent__start-text">
								The desk plans, prices and books. You approve every booking.
							</p>
							<ul className="billing-agent__ideas">
								{SCRIPTS.slice(0, OTHER_SCRIPT).map((item, index) => {
									const Icon = ideaIcon(item.id);
									return (
										<li
											key={item.id}
											className="billing-agent__idea-item"
											style={cssVars({ "--i": index })}
										>
											<button
												type="button"
												className="billing-agent__idea"
												data-selected={
													typing?.script === index ? "" : undefined
												}
												onClick={() => {
													setTouched(true);
													begin(item.prompt);
												}}
											>
												<Icon
													className="billing-agent__idea-icon"
													aria-hidden="true"
												/>
												<span className="billing-agent__idea-title">
													{item.chip}
												</span>
												<span
													className="billing-agent__pill"
													data-tone={
														item.steps.some((step) => step.approval)
															? "approval"
															: "quote"
													}
												>
													{ideaNote(item)}
												</span>
												<ArrowRightIcon
													className="billing-agent__idea-arrow"
													aria-hidden="true"
												/>
											</button>
										</li>
									);
								})}
							</ul>
						</div>
					) : (
						<>
							<p className="billing-agent__bubble" key={"bubble-" + prompt}>
								{prompt}
							</p>
							<ol className="billing-agent__plan">
								{steps.map((step, index) => {
									const state = stateOf(index);
									const approval = step.approval;
									const isActive = index === activeIndex;
									const isDone =
										index < run.shown &&
										state !== "approval-requested" &&
										state !== "input-streaming";
									const open =
										isActive ||
										(isDone &&
											(toggled.get(index) ??
												(index === lastDetail && !finishedRun)));
									const declined = state === "output-denied";
									const title = approval
										? isDone
											? declined
												? approval.declinedTitle
												: approval.approvedTitle
											: step.running
										: isDone
											? step.done
											: step.running;
									const pill =
										trace === index && isDone
											? "KES " +
												costOf(step, model).toLocaleString(LOCALE, {
													minimumFractionDigits: 2,
													maximumFractionDigits: 2,
												})
											: run.phase === "stopped" && state === "input-streaming"
												? "Stopped"
												: paused && state === "input-available"
													? "Paused"
													: state === "approval-responded" && approval
														? approval.amount
															? "Booked"
															: approval.id === "send"
																? "Sent"
																: "Held"
														: PILLS[state];
									const committed = steps
										.slice(0, index)
										.reduce(
											(sum, item, at) =>
												run.decisions[at] === "approved"
													? sum + (item.approval?.amount ?? 0)
													: sum,
											0,
										);
									const budget = script.budget ?? PER_BOOKING_LIMIT;
									return (
										<li
											key={run.script + "-" + index}
											className="billing-agent__task"
											data-state={state}
											data-active={isActive ? "" : undefined}
											data-trace={trace === index ? "" : undefined}
											style={cssVars({ "--i": index })}
											onMouseEnter={() => isDone && setTrace(index)}
											onMouseLeave={() => setTrace(null)}
										>
											<button
												type="button"
												className="billing-agent__task-head"
												aria-expanded={open}
												disabled={!isDone}
												onFocus={() => isDone && setTrace(index)}
												onBlur={() => setTrace(null)}
												onClick={() => {
													setTouched(true);
													setToggled((current) =>
														new Map(current).set(index, !open),
													);
												}}
											>
												<StatusCircle state={state} />
												<span className="billing-agent__task-title">
													<Swap text={title} />
												</span>
												<span
													className="billing-agent__pill"
													data-state={state}
													data-cost={trace === index && isDone ? "" : undefined}
												>
													<Swap text={pill} />
												</span>
												{isDone ? (
													<ChevronRightIcon
														className="billing-agent__chevron"
														data-open={open ? "" : undefined}
														aria-hidden="true"
													/>
												) : null}
											</button>
											<Reveal open={open}>
												<div className="billing-agent__task-body">
													<p className="billing-agent__task-text">
														{approval && !isDone
															? fill(approval.question, outcome)
															: isDone
																? approval
																	? declined
																		? approval.declinedSummary
																		: approval.approvedSummary
																	: fill(step.summary, outcome)
																: step.args}
													</p>
													<span className="billing-agent__chips-row">
														<span
															className="billing-agent__stat-chip"
															data-kind="tokens"
														>
															{(step.input + step.output).toLocaleString(
																LOCALE,
															)}{" "}
															tokens
														</span>
														{step.searches ? (
															<span
																className="billing-agent__stat-chip"
																data-kind="searches"
															>
																{step.searches}{" "}
																{step.searches === 1 ? "search" : "searches"}
															</span>
														) : null}
														{isDone ? (
															<span
																className="billing-agent__stat-chip"
																data-cost=""
															>
																<AnimatedNumber
																	value={costOf(step, model)}
																	format={KES_CENTS}
																	locales={LOCALE}
																/>
															</span>
														) : null}
													</span>
													{step.detail ? (
														<Reveal open={isDone}>
															<StepDetail
																detail={step.detail}
																outcome={outcome}
															/>
														</Reveal>
													) : null}
													{approval ? (
														<Reveal open={state === "approval-requested"}>
															<Confirmation
																className="billing-agent__approval"
																approval={{ id: approval.id }}
																state="approval-requested"
															>
																<ConfirmationTitle className="billing-agent__sr-title">
																	{approval.question}
																</ConfirmationTitle>
																<ConfirmationRequest>
																	<dl className="billing-agent__facts">
																		{approval.facts.map(([label, value]) => (
																			<div key={label}>
																				<dt>{label}</dt>
																				<dd>{fill(value, outcome)}</dd>
																			</div>
																		))}
																		{approval.amount ? (
																			<div data-total="">
																				<dt>Booking</dt>
																				<dd className="billing-agent__quote-val billing-agent__num">
																					<span>{money(approval.amount)}</span>
																					<span className="billing-agent__quote-sub">
																						{usdc(approval.amount)}
																					</span>
																				</dd>
																			</div>
																		) : null}
																	</dl>
																	{approval.amount ? (
																		<div className="billing-agent__budget">
																			<span className="billing-agent__bar">
																				<span
																					style={cssVars({
																						"--fill": committed / budget,
																					})}
																				/>
																				<span
																					data-new=""
																					style={cssVars({
																						"--from": committed / budget,
																						"--fill": approval.amount / budget,
																					})}
																				/>
																			</span>
																			<span className="billing-agent__budget-meta billing-agent__num">
																				{money(committed + approval.amount)} of{" "}
																				{money(budget)} ({usdc(budget)})
																				{script.budget ? " budget" : ""}
																			</span>
																		</div>
																	) : null}
																	<p className="billing-agent__note">
																		{approval.amount
																			? "Under the KES 200,000 (1,550 USDC) per-booking limit. Every booking needs your approval."
																			: "Nothing is charged. The agent waits for your go-ahead."}
																	</p>
																</ConfirmationRequest>
																<ConfirmationActions className="billing-agent__actions">
																	<ConfirmationAction
																		className="billing-agent__approve"
																		data-pressed={pressing ? "" : undefined}
																		onClick={() => decide("approved")}
																	>
																		<CheckIcon
																			className="size-3.5"
																			strokeWidth={2.5}
																		/>
																		{approval.action}
																	</ConfirmationAction>
																	<ConfirmationAction
																		className="billing-agent__skip"
																		variant="secondary"
																		onClick={() => decide("declined")}
																	>
																		Skip
																	</ConfirmationAction>
																</ConfirmationActions>
															</Confirmation>
														</Reveal>
													) : null}
												</div>
											</Reveal>
										</li>
									);
								})}
							</ol>
							{finishedRun ? (
								<div className="billing-agent__summary billing-agent__enter">
									<p>
										{answer.split(" ").map((word, index) => (
											<span key={index} style={cssVars({ "--w": index })}>
												{index === 0 ? word : " " + word}
											</span>
										))}
									</p>
								</div>
							) : null}
						</>
					)}
					{finishedRun && !busy ? (
						<Suggestions className="billing-agent__suggestions flex-wrap w-auto">
							{SCRIPTS.slice(0, OTHER_SCRIPT).map((item) => (
								<Suggestion
									key={item.id}
									suggestion={item.prompt}
									variant="secondary"
									className="billing-agent__chip"
									onClick={(text) => {
										setTouched(true);
										begin(text);
									}}
								>
									{item.chip}
								</Suggestion>
							))}
						</Suggestions>
					) : null}
				</div>
			</div>

			<footer className="billing-agent__foot">
				<Reveal open={!working}>
					<PromptInput
						className="billing-agent__composer"
						onSubmit={({ text }) => {
							if (typing) {
								send(typing.text, typing.script);
								return;
							}
							if (busy || !text.trim()) return;
							setTouched(true);
							send(text.trim(), scriptFor(text));
						}}
					>
						<PromptInputBody>
							{typing ? (
								<div className="billing-agent__typed" aria-hidden="true">
									{composerText}
									<span className="billing-agent__caret" />
								</div>
							) : (
								<PromptInputTextarea
									aria-label="Message the travel desk"
									placeholder="Ask the travel desk"
									className="billing-agent__textarea"
									value={composerText}
									rows={1}
									onChange={(event) => {
										setTouched(true);
										setDraft(event.target.value);
									}}
								/>
							)}
						</PromptInputBody>
						<PromptInputFooter className="billing-agent__composer-bar">
							<PromptInputSubmit
								className="billing-agent__send"
								aria-label="Send"
								data-pressed={typing?.pressed ? "" : undefined}
								disabled={!composerText.trim()}
							>
								<ArrowUpIcon className="size-4" strokeWidth={2.25} />
							</PromptInputSubmit>
						</PromptInputFooter>
					</PromptInput>
				</Reveal>

				<div className="billing-agent__bar-row">
					<Context
						usedTokens={totals.input + totals.output}
						maxTokens={CONTEXT_WINDOW}
					>
						<ContextTrigger
							className="billing-agent__usage"
							aria-label="Usage and cost breakdown"
						>
							<span
								className="billing-agent__live"
								data-tone={working && !paused ? "running" : "neutral"}
							/>
							<span>
								<AnimatedNumber
									key={usageKey}
									value={totals.input + totals.output}
									locales={LOCALE}
								/>
								<span className="billing-agent__unit"> tokens</span>
							</span>
							<span className="billing-agent__usage-sep">·</span>
							<AnimatedNumber
								key={usageKey}
								value={costOf(totals, model)}
								format={KES_CENTS}
								locales={LOCALE}
							/>
							<span className="billing-agent__usage-sep">·</span>
							<span className="billing-agent__clock">{clock(elapsed)}</span>
						</ContextTrigger>
						<ContextContent
							className="billing-agent-popover"
							data-theme="light"
							side="top"
							align="start"
						>
							<ContextContentHeader />
							<ContextContentBody className="billing-agent__breakdown">
								<ContextUsage
									label={"Tokens · " + model.name}
									value={
										"KES " +
										costOf(
											{ input: totals.input, output: totals.output },
											model,
										).toFixed(2)
									}
								/>
								<ContextUsage
									label={
										totals.searches + " supplier searches × KES " + SEARCH_FEE
									}
									value={"KES " + (totals.searches * SEARCH_FEE).toFixed(2)}
								/>
							</ContextContentBody>
							<ContextContentFooter>
								<span className="text-muted-foreground">Agent cost</span>
								<span className="billing-agent__breakdown-total">
									{"KES " + costOf(totals, model).toFixed(2)}
								</span>
							</ContextContentFooter>
							<ContextContentBody className="billing-agent__breakdown">
								<ContextUsage
									label="Bookings"
									value={booked > 0 ? moneyWithUsdc(booked) : money(0)}
								/>
								<p className="billing-agent__breakdown-note">
									Paid to suppliers, not agent cost
								</p>
							</ContextContentBody>
						</ContextContent>
					</Context>
					<span className="billing-agent__controls">
						<ModelPicker
							model={model}
							reasoning={reasoning}
							onModel={(next) => {
								setTouched(true);
								setModel(next);
							}}
							onReasoning={(next) => {
								setTouched(true);
								setReasoning(next);
							}}
						/>
						{run.phase === "approval" ? (
							<button
								type="button"
								className="billing-agent__text-button"
								onClick={() => {
									setTouched(true);
									setApproveAll(true);
								}}
							>
								Approve all
							</button>
						) : working ? (
							<button
								type="button"
								className="billing-agent__pill-button"
								onClick={() => {
									setTouched(true);
									setPaused((value) => !value);
								}}
							>
								{paused ? (
									<PlayIcon className="size-3" />
								) : (
									<PauseIcon className="size-3" />
								)}
								{paused ? "Resume" : "Pause"}
							</button>
						) : null}
						{working ? (
							<button
								type="button"
								className="billing-agent__round-button"
								aria-label="Stop"
								onClick={() => {
									setTouched(true);
									setPaused(false);
									dispatch({ type: "stop" });
								}}
							>
								<XIcon className="size-3.5" />
							</button>
						) : null}
						{finishedRun && !busy ? (
							<button
								type="button"
								className="billing-agent__primary"
								onClick={() => {
									setTouched(true);
									begin(prompt);
								}}
							>
								<RotateCcwIcon className="size-3.5" />
								Re-run
							</button>
						) : null}
					</span>
				</div>
			</footer>
		</div>
	);
}
