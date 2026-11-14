import { setTimeout as sleep } from "node:timers/promises";

import { TestClockStatus } from "@senly/shared";

import type { DevApp } from "../../core/dev-app";
import { DURATION_FORMS, parseDuration } from "../../core/duration";
import { CLI_ERROR_AGENT } from "../../core/error-agents";
import { CliError } from "../../core/errors";
import { plain } from "../../core/redact";
import { cli } from "../../core/runner";
import { clockPath, clockRequest, type TestClock } from "./app";
import { clockError, iso } from "./errors";

export const formatDuration = (ms: number): string => {
	if (ms < 1000) return `${Math.round(ms)}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1).replace(/\.0$/, "")}s`;
	const total = Math.round(ms / 1000);
	const seconds = total % 60;
	return seconds === 0
		? `${Math.floor(total / 60)}m`
		: `${Math.floor(total / 60)}m ${seconds}s`;
};

export const waitForClock = async (input: {
	app: DevApp;
	id: string;
	timeoutMs: number;
	intervalMs: number;
	resume: string;
}): Promise<TestClock> => {
	const { app, id, timeoutMs, intervalMs, resume } = input;
	const deadline = Date.now() + timeoutMs;
	let current = await clockRequest<TestClock>(app, clockPath(id), {
		method: "GET",
	});
	while (current.status === TestClockStatus.ADVANCING) {
		const left = deadline - Date.now();
		if (left <= 0) {
			throw new CliError({
				reason: "timeout",
				message: `Can't confirm whether test clock ${id} finished advancing. It was still advancing after ${formatDuration(timeoutMs)}.`,
				rows: [
					[
						"Likely cause",
						"no Senly worker is processing the test-clock-advance queue",
					],
				],
				fix: {
					text: "Check the test clock with:",
					command: cli("clocks", "inspect", id),
				},
				data: { clock: id, timeoutMs },
			});
		}
		await sleep(Math.min(intervalMs, left));
		current = await clockRequest<TestClock>(app, clockPath(id), {
			method: "GET",
		});
	}
	if (current.status === TestClockStatus.FAILED) {
		const failure = current.failure ?? {
			code: "TEST_CLOCK_ADVANCE_FAILED",
			message: "The test clock stopped at an event that failed.",
			context: { test_clock_id: current.id },
		};
		throw (
			clockError(failure, resume) ??
			new CliError({
				reason: "test_clock_advance_failed",
				message: `Failed to advance test clock ${id}. It stopped at an event that failed.`,
				rows: [
					["Stopped at", iso(current.frozen_time)],
					["Cause", plain(failure.message)],
				],
				fix: { text: "Fix the cause, then resume with:", command: resume },
				data: { clock: id, stoppedAt: iso(current.frozen_time) },
				agent: CLI_ERROR_AGENT.test_clock_advance_failed,
			})
		);
	}
	return current;
};

export const parseTimeout = (raw: string, fix: string): number => {
	const ms = parseDuration(raw);
	if (ms !== null) return ms;
	throw new CliError({
		reason: "invalid_duration",
		message: `Can't use --timeout ${raw}.`,
		rows: [["Expected", DURATION_FORMS]],
		fix: { text: "Wait up to 2 minutes with:", command: fix },
		data: { option: "timeout", value: raw },
	});
};
