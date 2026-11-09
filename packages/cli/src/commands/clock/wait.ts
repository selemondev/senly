import { setTimeout as sleep } from "node:timers/promises";

import { TestClockStatus } from "@senly/shared";

import type { DevApp } from "../../core/dev-app";
import { CLI_ERROR_AGENT } from "../../core/error-agents";
import { CliError } from "../../core/errors";
import { cli } from "../../core/runner";
import { clockPath, clockRequest, type TestClock } from "./app";
import { clockError, iso } from "./errors";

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
				code: "TEST_CLOCK_WAIT_TIMEOUT",
				message: `${id} is still advancing after ${timeoutMs / 1000}s`,
				why: "The advance runs as a job on the Senly worker, and the clock didn't reach READY or FAILED in time. This usually means no worker is processing the test-clock-advance queue.",
				fix: `check that a Senly worker processing the test-clock-advance queue is running, then watch the clock with ${cli("clock", "list")}`,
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
				code: failure.code,
				message: failure.message,
				why: `The clock stopped at ${iso(current.frozen_time)}.`,
				fix: `fix the cause, then run ${resume} to resume`,
				agent: CLI_ERROR_AGENT.TEST_CLOCK_ADVANCE_FAILED,
			})
		);
	}
	return current;
};
