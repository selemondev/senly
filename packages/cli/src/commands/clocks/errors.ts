import type { AgentGuidance } from "@senly/core/errors";

import { apiErrorAgent, apiErrorMessage } from "../../core/dev-app";
import { CLI_ERROR_AGENT, type Reason } from "../../core/error-agents";
import { CliError, type CliErrorInput } from "../../core/errors";
import { plain } from "../../core/redact";
import { cli } from "../../core/runner";

export interface ClockErrorContext {
	test_clock_id?: string;
	frozen_time?: number;
	requested_to?: number;
	advance_target?: number | null;
	latest_allowed_to?: number;
	searched_to?: number;
	limit?: number | string;
	customer_id?: string;
	outcome?: string;
	kind?: string;
	allowed?: string[];
	account?: string;
	failed_at?: number;
	event?: { type: string; id: string };
	cause?: { code: string; message: string };
}

export interface ClockFailure {
	code: string;
	message: string;
	context: ClockErrorContext;
	location?: string;
	agent?: AgentGuidance;
}

type ClockReason = Extract<
	Reason,
	| "test_clocks_disabled"
	| "test_clock_not_found"
	| "test_clock_time_backwards"
	| "test_clock_advancing"
	| "test_clock_advance_too_far"
	| "test_clock_no_next_event"
	| "test_clock_customer_limit"
	| "test_clock_customer_immutable"
	| "invalid_test_clock_outcome"
	| "test_clock_account_not_on_clock"
	| "test_clock_advance_failed"
>;

type Mapped = Omit<CliErrorInput, "reason" | "agent">;

const CLOCK_REASONS: readonly ClockReason[] = [
	"test_clocks_disabled",
	"test_clock_not_found",
	"test_clock_time_backwards",
	"test_clock_advancing",
	"test_clock_advance_too_far",
	"test_clock_no_next_event",
	"test_clock_customer_limit",
	"test_clock_customer_immutable",
	"invalid_test_clock_outcome",
	"test_clock_account_not_on_clock",
	"test_clock_advance_failed",
];

const isString = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

export const iso = (unix: number | null | undefined): string =>
	unix !== null && unix !== undefined && Number.isFinite(unix)
		? new Date(unix * 1000).toISOString()
		: "unknown";

const text = (value: string | null | undefined, fallback = ""): string =>
	value !== null &&
	value !== undefined &&
	Object.prototype.toString.call(value) === "[object String]"
		? plain(value)
		: fallback;

const id = (c: ClockErrorContext): string => text(c.test_clock_id, "<clock>");

const MAPPINGS: Record<
	ClockReason,
	(c: ClockErrorContext, rerun: string) => Mapped
> = {
	test_clocks_disabled: (_c, rerun) => ({
		message: "Can't use test clocks. The app has them turned off.",
		rows: [["Missing", "testClocks: true in createSenly"]],
		fix: {
			text: "Add it, restart the app with NODE_ENV=development, then run:",
			command: rerun,
		},
	}),
	test_clock_not_found: (c) => ({
		message: `Couldn't find test clock ${id(c)}.`,
		fix: { text: "List the test clocks with:", command: cli("clocks", "list") },
		data: { clock: id(c) },
	}),
	test_clock_time_backwards: (c) => ({
		message: `Can't advance test clock ${id(c)}. The time is not after the clock's.`,
		rows: [
			["Clock time", iso(c.frozen_time)],
			["Requested", iso(c.requested_to)],
		],
		fix: {
			text: "Advance by one day with:",
			command: cli("clocks", "advance", id(c), "--to", "1d"),
		},
		data: {
			clock: id(c),
			time: iso(c.frozen_time),
			requested: iso(c.requested_to),
		},
	}),
	test_clock_advancing: (c, rerun) => ({
		message: `Can't change test clock ${id(c)}. It is advancing.`,
		rows: [
			["Advancing to", iso(c.advance_target)],
			["Check with", cli("clocks", "list")],
		],
		fix: { text: "When the test clock is ready, run:", command: rerun },
		data: { clock: id(c), advancingTo: iso(c.advance_target) },
	}),
	test_clock_advance_too_far: (c) => ({
		message: `Can't advance test clock ${id(c)}. The time is more than two billing periods ahead.`,
		rows: [
			["Requested", iso(c.requested_to)],
			["Latest allowed", iso(c.latest_allowed_to)],
		],
		fix: {
			text: "Advance to the latest allowed time with:",
			command: cli(
				"clocks",
				"advance",
				id(c),
				"--to",
				iso(c.latest_allowed_to),
			),
		},
		data: {
			clock: id(c),
			requested: iso(c.requested_to),
			latestAllowed: iso(c.latest_allowed_to),
		},
	}),
	test_clock_no_next_event: (c) => ({
		message: `Can't advance test clock ${id(c)} to its next billing event. None is due.`,
		rows: [
			["Clock time", iso(c.frozen_time)],
			["Searched to", iso(c.searched_to)],
		],
		fix: {
			text: "Advance by 30 days with:",
			command: cli("clocks", "advance", id(c), "--to", "30d"),
		},
		data: {
			clock: id(c),
			time: iso(c.frozen_time),
			searchedTo: iso(c.searched_to),
		},
	}),
	test_clock_customer_limit: (c) => ({
		message: `Can't add a customer to test clock ${id(c)}. It holds ${c.limit ?? 100} customers.`,
		fix: {
			text: "Create another test clock with:",
			command: cli("clocks", "create"),
		},
		data: { clock: id(c), limit: c.limit ?? 100 },
	}),
	test_clock_customer_immutable: (c) => ({
		message: `Can't move customer ${text(c.customer_id)} to another test clock.`,
		rows: [
			["Rule", "a customer stays on the test clock it was created on"],
			["Instead", `create a new customer with test_clock_id ${id(c)}`],
		],
		data: { clock: id(c), customer: text(c.customer_id) },
	}),
	invalid_test_clock_outcome: (c) => {
		const allowed = (c.allowed ?? []).map((item) => plain(item));
		const kind = text(c.kind, "payment");
		return {
			message: `Can't queue the ${kind} outcome ${text(c.outcome)}.`,
			rows: [["Allowed", allowed.join(", ")]],
			fix: {
				text: "Queue an allowed outcome with:",
				command: cli(
					"clocks",
					"outcomes",
					"add",
					id(c),
					allowed[0] ?? "success",
					...(kind === "payment" ? [] : ["--kind", kind]),
				),
			},
			data: {
				outcome: text(c.outcome),
				allowed,
				kind,
			},
		};
	},
	test_clock_account_not_on_clock: (c) => ({
		message: `Can't pay account ${text(c.account)} on test clock ${id(c)}.`,
		rows: [
			[
				"Cause",
				`the account belongs to customer ${text(c.customer_id)}, who isn't on this test clock`,
			],
			[
				"Instead",
				"pass an invoice number from this test clock's customers as --account",
			],
		],
		data: {
			clock: id(c),
			account: text(c.account),
			customer: text(c.customer_id),
		},
	}),
	test_clock_advance_failed: (c, rerun) => ({
		message:
			c.event === undefined
				? `Failed to advance test clock ${id(c)}. It stopped at an event that failed.`
				: `Failed to advance test clock ${id(c)}. It stopped at ${text(c.event.type)} ${text(c.event.id)}.`,
		rows: [
			["Stopped at", iso(c.failed_at)],
			["Cause", text(c.cause?.message, "the app reported no cause")],
		],
		fix: { text: "Fix the cause, then resume with:", command: rerun },
		data: { clock: id(c), stoppedAt: iso(c.failed_at) },
	}),
};

const clockReason = (failure: ClockFailure): ClockReason | undefined => {
	if (failure.code === "VALIDATION_ERROR" && failure.location === "path")
		return "test_clock_not_found";
	const lowered = failure.code.toLowerCase();
	return CLOCK_REASONS.find((reason) => reason === lowered);
};

export const clockError = (
	failure: ClockFailure,
	rerun: string,
	known: ClockErrorContext = {},
): CliError | undefined => {
	const reason = clockReason(failure);
	if (reason === undefined) return undefined;
	return new CliError({
		reason,
		agent: failure.agent ?? CLI_ERROR_AGENT[reason],
		...MAPPINGS[reason]({ ...known, ...failure.context }, rerun),
	});
};

// STRUCTURAL: decodes an untrusted HTTP JSON error body from the dev app API boundary.
const readFailure = (body: unknown): ClockFailure | undefined => {
	if (!(body instanceof Object) || !("error" in body)) return undefined;
	const { error } = body;
	if (
		!(error instanceof Object) ||
		!("code" in error) ||
		!isString(error.code) ||
		!("message" in error) ||
		!isString(error.message)
	)
		return undefined;
	// SAFETY: Senly's serializeApiError writes each test clock code's context with the fields in ClockErrorContext.
	const context =
		"context" in error &&
		error.context instanceof Object &&
		!Array.isArray(error.context)
			? (error.context as ClockErrorContext)
			: {};
	const failure: ClockFailure = {
		code: error.code,
		message: error.message,
		context,
	};
	if ("location" in error && isString(error.location)) {
		failure.location = error.location;
	}
	const agent = apiErrorAgent(body);
	if (agent !== undefined) failure.agent = agent;
	return failure;
};

// STRUCTURAL: boundary error mapper accepting an unparsed HTTP JSON body from readJson().
export const clockApiError = (
	response: Response,
	body: unknown,
	rerun: string,
	known: ClockErrorContext = {},
): CliError => {
	const failure = readFailure(body);
	return (
		(failure && clockError(failure, rerun, known)) ??
		new CliError({
			reason: "api_error",
			message: "Failed to complete the test clock request.",
			rows: [["App said", plain(apiErrorMessage(response, body))]],
			fix: { text: "Check the setup with:", command: cli("doctor") },
			agent: apiErrorAgent(body),
		})
	);
};
