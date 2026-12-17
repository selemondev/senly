import { TestClockStatus } from "@senly/shared";

import { reportCancel } from "../../core/abort";
import {
	DURATION_FORMS,
	formatDuration,
	parseDuration,
	parseTimeout,
} from "../../core/duration";
import { CliError, nextStep } from "../../core/errors";
import { cli, quote } from "../../core/runner";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import {
	clockArg,
	clockOptions,
	clockPath,
	clockRequest,
	clockRows,
	clockSchema,
	connect,
	parseIsoDate,
	type TestClock,
	working,
} from "./app";
import { iso } from "./errors";
import { waitForClock } from "./wait";

const POLL_MS = 1000;

const HOUR = 3600;
const UNIT_SECONDS = { h: HOUR, d: 24 * HOUR, w: 7 * 24 * HOUR } as const;

const RELATIVE = /^([1-9]\d*)([hdwm])$/;

const TO_EXPECTED =
	"an ISO date like 2030-01-31, or a time from the clock's: 12h, 30d, 2w, 1m";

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

export default defineCommand({
	name: "advance",
	summary: "Advance a test clock",
	args: clockArg,
	options: {
		...clockOptions,
		to: {
			type: "string",
			hint: "<TIME>",
			summary:
				"Set the target time: an ISO date, or 12h, 30d, 2w, 1m from the clock",
		},
		"next-event": {
			type: "boolean",
			default: false,
			summary:
				"Advance to the next renewal, trial end or dunning retry, run it and stop",
		},
		wait: {
			type: "boolean",
			negatable: true,
			default: false,
			summary: "Wait until the test clock is ready or failed",
		},
		timeout: {
			type: "string",
			hint: "<DURATION>",
			default: "2m",
			summary: "Set how long --wait waits before giving up, such as 30s or 2m",
		},
	},
	examples: [
		"npx @senly/cli clocks advance clock_1 --to 30d",
		"npx @senly/cli clocks advance clock_1 --to 2030-02-15 --wait --timeout 1m",
	],
	notes: [
		"Without --wait the advance is reported as accepted and the command exits 0.",
		"--to 1m keeps the day of the month on the billing time zone's calendar.",
	],
	context: ["billing-file", "app"],
	result: t.object({
		clock: clockSchema,
		outcome: t.enum(["accepted", "advanced"]),
	}),
	run: async (ctx) => {
		const { args, options, output } = ctx;
		if (options["next-event"] === (options.to !== undefined)) {
			throw new CliError({
				reason: "invalid_arguments",
				message: `Can't advance test clock ${args.clock}. Send --to or --next-event, not both and not neither.`,
				rows: [
					["--to", options.to ?? "not set"],
					["--next-event", options["next-event"] ? "set" : "not set"],
				],
				fix: {
					text: "Advance to the next billing event with:",
					command: cli("clocks", "advance", args.clock, "--next-event"),
				},
				data: { options: ["to", "next-event"] },
			});
		}
		const timeFlags = options["next-event"]
			? ["--next-event"]
			: ["--to", options.to ?? ""];
		const target = options.to === undefined ? null : parseTarget(options.to);
		const timeoutMs = parseDuration(options.timeout);
		if (options.to !== undefined && target === null && timeoutMs === null) {
			throw new CliError({
				reason: "invalid_arguments",
				message: `Can't advance test clock ${args.clock}. 2 options are invalid.`,
				rows: [
					["--to", `${options.to} isn't ${TO_EXPECTED}`],
					["--timeout", `${options.timeout} isn't ${DURATION_FORMS}`],
				],
				fix: {
					text: "Advance by 30 days and wait up to 2 minutes with:",
					command: cli(
						"clocks",
						"advance",
						args.clock,
						"--to",
						"30d",
						"--wait",
						"--timeout",
						"2m",
					),
				},
				data: { options: ["to", "timeout"] },
			});
		}
		if (options.to !== undefined && target === null) {
			throw new CliError({
				reason: "invalid_time",
				message: `Can't read the time ${options.to}.`,
				rows: [["Expected", TO_EXPECTED]],
				fix: {
					text: "Advance by 30 days with:",
					command: cli("clocks", "advance", args.clock, "--to", "30d"),
				},
				data: { option: "to", value: options.to },
			});
		}
		const waitMs = parseTimeout(options.timeout, {
			text: "Wait up to 2 minutes with:",
			command: cli(
				"clocks",
				"advance",
				args.clock,
				...timeFlags,
				"--wait",
				"--timeout",
				"2m",
			),
		});
		const typed = cli("clocks", "advance", args.clock, ...timeFlags);
		const app = await connect(ctx, options.wait ? `${typed} --wait` : typed);

		let to: number | null = null;
		if (target?.kind === "absolute") {
			to = target.to;
		} else if (target) {
			const current = await clockRequest<TestClock>(
				app,
				clockPath(args.clock),
				{ method: "GET" },
				{ test_clock_id: args.clock },
			);
			if (target.unit === "m") {
				const { addZonedMonths, resolveBillingTimeZone } =
					await import("@senly/core");
				to = Math.floor(
					addZonedMonths(
						new Date(current.frozen_time * 1000),
						target.count,
						resolveBillingTimeZone({ defaultTimeZone: app.billingTimeZone }),
					).getTime() / 1000,
				);
			} else {
				to = current.frozen_time + target.count * UNIT_SECONDS[target.unit];
			}
		}

		const label =
			to === null
				? `Advancing test clock ${args.clock} to its next billing event…`
				: `Advancing test clock ${args.clock} to ${iso(to)}…`;
		let clock = await working(output, label, () =>
			clockRequest<TestClock>(
				app,
				clockPath(args.clock, "advance"),
				{ method: "POST", body: to === null ? { next_event: true } : { to } },
				{ test_clock_id: args.clock },
			),
		);

		if (clock.status === TestClockStatus.ADVANCING) {
			reportCancel({
				state: `Test clock ${args.clock} continues to advance.`,
				fix: {
					text: "Check the test clock with:",
					command: cli("clocks", "inspect", args.clock),
				},
				data: { clock: args.clock },
			});
		}

		if (options.wait) {
			const resume = [
				cli(
					"clocks",
					"advance",
					args.clock,
					...(to === null ? ["--next-event"] : ["--to", iso(to)]),
					"--wait",
				),
				...(options.url === undefined ? [] : ["--url", quote(options.url)]),
			].join(" ");
			clock = await working(
				output,
				`Waiting up to ${formatDuration(waitMs)} for the billing that falls due…`,
				() =>
					waitForClock({
						app,
						id: args.clock,
						timeoutMs: waitMs,
						intervalMs: POLL_MS,
						resume,
					}),
			);
		}

		const advanced = clock.status === TestClockStatus.READY;
		output.receipt(advanced ? "Advanced" : "Accepted", clock.id);
		output.rows(clockRows(clock));
		return {
			json: { clock, outcome: advanced ? "advanced" : "accepted" },
			text: clock.id,
			next: advanced
				? []
				: [
						nextStep(
							"Check the test clock",
							cli("clocks", "inspect", clock.id),
						),
					],
		};
	},
});
