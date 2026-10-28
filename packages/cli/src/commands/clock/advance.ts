import { setTimeout as sleep } from "node:timers/promises";

import { defineCommand } from "citty";

import { withSpinner } from "../../core/dev-app";
import { CliError, EXIT } from "../../core/errors";
import { createOutput } from "../../core/output";
import { cli, quote } from "../../core/runner";
import {
	clockArgs,
	clockPath,
	clockRequest,
	connect,
	idArg,
	parseIsoDate,
	showClock,
	type TestClock,
} from "./app";
import { clockError, iso } from "./errors";

const POLL_MS = 1000;

const HOUR = 3600;
const UNIT_SECONDS = { h: HOUR, d: 24 * HOUR, w: 7 * 24 * HOUR } as const;

const RELATIVE = /^([1-9]\d*)([hdwm])$/;

type Target =
	| { kind: "absolute"; to: number }
	| { kind: "relative"; count: number; unit: "h" | "d" | "w" | "m" };

const parseTarget = (raw: string): Target | null => {
	const match = RELATIVE.exec(raw);
	if (match !== null) {
		const unit = match[2];
		if (unit === "h" || unit === "d" || unit === "w" || unit === "m")
			return { kind: "relative", count: Number(match[1]), unit };
	}
	const to = parseIsoDate(raw);
	return to === null ? null : { kind: "absolute", to };
};

/** Calendar months keep the day of the month, clamped to the target month's last day (Jan 31 + 1m = Feb 28). */
const addMonths = (fromUnix: number, count: number): number => {
	const date = new Date(fromUnix * 1000);
	const day = date.getUTCDate();
	date.setUTCDate(1);
	date.setUTCMonth(date.getUTCMonth() + count);
	const lastDay = new Date(
		Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
	).getUTCDate();
	date.setUTCDate(Math.min(day, lastDay));
	return Math.floor(date.getTime() / 1000);
};

export default defineCommand({
	meta: {
		name: "advance",
		description:
			"Move a test clock forward and run the billing that falls due on the way",
	},
	args: {
		...clockArgs,
		id: idArg,
		to: {
			type: "string",
			description:
				"An ISO date, or a time from the clock's current time: 12h, 30d, 2w, 1m",
			valueHint: "date|30d",
			required: true,
		},
		wait: {
			type: "boolean",
			description: "Wait until the clock is READY or FAILED",
			default: false,
		},
		timeout: {
			type: "string",
			description: "Seconds --wait waits before giving up",
			valueHint: "seconds",
			default: "120",
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		const target = parseTarget(args.to);
		if (target === null) {
			throw new CliError({
				code: "INVALID_TIME",
				message: `Can't read the time ${args.to}`,
				why: "--to takes an ISO date like 2030-01-31, or a time from the clock's current time: 12h, 30d, 2w or 1m.",
				fix: cli("clock", "advance", "<id>", "--to", "30d"),
				exit: EXIT.usage,
			});
		}
		const timeout = Number(args.timeout);
		if (!Number.isFinite(timeout) || timeout <= 0) {
			throw new CliError({
				code: "INVALID_TIMEOUT",
				message: `Can't use --timeout ${args.timeout}`,
				why: "--timeout takes a number of seconds above 0.",
				fix: cli("clock", "advance", args.id, "--to", args.to, "--wait"),
				exit: EXIT.usage,
			});
		}
		output.intro(`Advance ${args.id}`);
		const typed = cli("clock", "advance", args.id, "--to", args.to);
		const app = await connect(args, args.wait ? `${typed} --wait` : typed);

		let to: number;
		if (target.kind === "absolute") {
			to = target.to;
		} else {
			const current = await clockRequest<TestClock>(
				app,
				clockPath(args.id),
				{ method: "GET" },
				{ test_clock_id: args.id },
			);
			to =
				target.unit === "m"
					? addMonths(current.frozen_time, target.count)
					: current.frozen_time + target.count * UNIT_SECONDS[target.unit];
		}

		let clock = await withSpinner(
			output,
			`Advancing to ${iso(to)}`,
			() =>
				clockRequest<TestClock>(
					app,
					clockPath(args.id, "advance"),
					{ method: "POST", body: { to } },
					{ test_clock_id: args.id },
				),
			() => `Advancing to ${iso(to)}`,
		);

		if (args.wait) {
			// A relative --to would count from where the clock stopped, so resuming names the absolute target.
			const resume = [
				cli("clock", "advance", args.id, "--to", iso(to), "--wait"),
				...(args.url === undefined ? [] : ["--url", quote(args.url)]),
			].join(" ");
			clock = await withSpinner(
				output,
				"Running the billing that falls due",
				async () => {
					const deadline = Date.now() + timeout * 1000;
					let current = await clockRequest<TestClock>(app, clockPath(args.id), {
						method: "GET",
					});
					while (current.status === "ADVANCING") {
						const left = deadline - Date.now();
						if (left <= 0) {
							throw new CliError({
								code: "TEST_CLOCK_WAIT_TIMEOUT",
								message: `${args.id} is still advancing after ${args.timeout}s`,
								why: "The advance runs as a job on the Senly worker, and the clock didn't reach READY or FAILED in time. This usually means no worker is processing the test-clock-advance queue.",
								fix: `check that a Senly worker processing the test-clock-advance queue is running, then watch the clock with ${cli("clock", "list")}`,
							});
						}
						await sleep(Math.min(POLL_MS, left));
						current = await clockRequest<TestClock>(app, clockPath(args.id), {
							method: "GET",
						});
					}
					if (current.status === "FAILED") {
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
							})
						);
					}
					return current;
				},
				(ready) => `Clock is at ${iso(ready.frozen_time)}`,
			);
		}

		showClock(output, clock);
		output.outro(
			clock.status === "READY"
				? "Clock is ready"
				: `The clock advances in the background. Check it with ${cli("clock", "list")}`,
		);
		output.result(clock);
	},
});
