import type { AgentGuidance } from "@senly/core/errors";

import { apiErrorAgent, apiErrorMessage } from "../../core/dev-app";
import {
	CLI_ERROR_AGENT,
	type CliErrorCode,
	isCliErrorCode,
} from "../../core/error-agents";
import { CliError, EXIT } from "../../core/errors";
import { cli } from "../../core/runner";

export interface ClockErrorContext {
	test_clock_id?: string;
	frozen_time?: number;
	requested_to?: number;
	advance_target?: number | null;
	latest_allowed_to?: number;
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

interface Mapped {
	why: string;
	fix: string;
	exit: 1 | 2 | 3;
}

export const iso = (unix: number | null | undefined): string =>
	typeof unix === "number" ? new Date(unix * 1000).toISOString() : "unknown";

const id = (c: ClockErrorContext): string => c.test_clock_id ?? "<id>";

const MAPPINGS: Partial<
	Record<CliErrorCode, (c: ClockErrorContext, rerun: string) => Mapped>
> = {
	TEST_CLOCKS_DISABLED: () => ({
		why: "testClocks is not set in createSenly.",
		fix: "Add testClocks: true to createSenly, then restart the app with NODE_ENV=development.",
		exit: EXIT.refused,
	}),
	TEST_CLOCK_NOT_FOUND: (c) => ({
		why: `There is no test clock ${id(c)}, or it was deleted.`,
		fix: cli("clock", "list"),
		exit: EXIT.failure,
	}),
	TEST_CLOCK_TIME_BACKWARDS: (c) => ({
		why: `The clock is at ${iso(c.frozen_time)} and the requested time is ${iso(c.requested_to)}.`,
		fix: cli("clock", "advance", id(c), "--to", "1d"),
		exit: EXIT.usage,
	}),
	TEST_CLOCK_ADVANCING: (c, rerun) => ({
		why: `The clock is advancing to ${iso(c.advance_target)}.`,
		fix: `wait until ${cli("clock", "list")} shows it READY, then run ${rerun}`,
		exit: EXIT.failure,
	}),
	TEST_CLOCK_ADVANCE_TOO_FAR: (c) => ({
		why: `The latest allowed time is ${iso(c.latest_allowed_to)}.`,
		fix: cli("clock", "advance", id(c), "--to", iso(c.latest_allowed_to)),
		exit: EXIT.usage,
	}),
	TEST_CLOCK_CUSTOMER_LIMIT: (c) => ({
		why: `Clock ${id(c)} already holds ${c.limit ?? 100} customers.`,
		fix: cli("clock", "create"),
		exit: EXIT.failure,
	}),
	TEST_CLOCK_CUSTOMER_IMMUTABLE: (c) => ({
		why: `Customer ${c.customer_id ?? ""} stays on the clock it was created on.`,
		fix: `create a new customer with test_clock_id ${id(c)}`,
		exit: EXIT.failure,
	}),
	INVALID_TEST_CLOCK_OUTCOME: (c) => {
		const allowed = c.allowed ?? [];
		return {
			why: `${c.outcome ?? ""} isn't one of: ${allowed.join(", ")}.`,
			fix: cli(
				"clock",
				"outcomes",
				id(c),
				allowed[0] ?? "success",
				...(c.kind === "refund" ? ["--kind", "refund"] : []),
			),
			exit: EXIT.usage,
		};
	},
	TEST_CLOCK_ACCOUNT_NOT_ON_CLOCK: (c) => ({
		why: `Account ${c.account ?? ""} belongs to customer ${c.customer_id ?? ""}, who isn't on clock ${id(c)}.`,
		fix: `run ${cli("clock", "paybill", id(c))} with an invoice number from this clock's customers as --account`,
		exit: EXIT.failure,
	}),
	TEST_CLOCK_ADVANCE_FAILED: (c, rerun) => ({
		why: `It stopped at ${c.event?.type ?? "an event"} ${c.event?.id ?? ""} (${iso(c.failed_at)}): ${c.cause?.message ?? ""}`,
		fix: `fix the cause, then run ${rerun} to resume`,
		exit: EXIT.failure,
	}),
};

const mappedCode = (failure: ClockFailure): CliErrorCode | undefined => {
	if (failure.code === "VALIDATION_ERROR" && failure.location === "path")
		return "TEST_CLOCK_NOT_FOUND";
	return isCliErrorCode(failure.code) ? failure.code : undefined;
};

export const clockError = (
	failure: ClockFailure,
	rerun: string,
	known: ClockErrorContext = {},
): CliError | undefined => {
	const mapped = mappedCode(failure);
	const mapping = mapped && MAPPINGS[mapped];
	if (mapped === undefined || mapping === undefined) return undefined;
	return new CliError({
		code: failure.code,
		message: failure.message,
		agent: failure.agent ?? CLI_ERROR_AGENT[mapped],
		...mapping({ ...known, ...failure.context }, rerun),
	});
};

const readFailure = (body: unknown): ClockFailure | undefined => {
	if (typeof body !== "object" || body === null || !("error" in body))
		return undefined;
	const { error } = body;
	if (
		typeof error !== "object" ||
		error === null ||
		!("code" in error) ||
		typeof error.code !== "string" ||
		!("message" in error) ||
		typeof error.message !== "string"
	)
		return undefined;
	// SAFETY: Senly's serializeApiError writes each test clock code's context with the fields in ClockErrorContext.
	const context =
		"context" in error &&
		typeof error.context === "object" &&
		error.context !== null
			? (error.context as ClockErrorContext)
			: {};
	const failure: ClockFailure = {
		code: error.code,
		message: error.message,
		context,
	};
	if ("location" in error && typeof error.location === "string") {
		failure.location = error.location;
	}
	const agent = apiErrorAgent(body);
	if (agent !== undefined) failure.agent = agent;
	return failure;
};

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
			code: "API_FAILED",
			message: "The app couldn't complete the test clock request",
			why: apiErrorMessage(response, body),
			fix: cli("doctor"),
			agent: apiErrorAgent(body),
		})
	);
};
