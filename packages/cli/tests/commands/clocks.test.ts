import { tunnelEventsToken } from "@senly/core/security";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { formatDuration } from "../../src/core/duration";
import { CLI_ERROR_AGENT } from "../../src/core/error-agents";
import { splitCommand } from "../../src/core/errors";
import { parseCommand, resolveCommand } from "../../src/framework/parse";
import { main } from "../../src/main";
import { useNpxRunner } from "../npx-runner";
import { type CliRun, fakePrompts, runMain } from "../support/cli";
import {
	type DevApp,
	type JsonValue,
	json,
	makeProject,
	startDevApp,
	type TestProject,
} from "./dev-app";

useNpxRunner();

let project: TestProject;
let app: DevApp | undefined;
const savedNodeEnv = process.env.NODE_ENV;
const savedSecret = process.env.SENLY_WEBHOOK_SECRET;

beforeEach(async () => {
	process.env.NODE_ENV = "development";
	delete process.env.SENLY_WEBHOOK_SECRET;
	project = await makeProject({ basePath: "/api/billing", secret: "s3cret" });
});

afterEach(async () => {
	await app?.close();
	app = undefined;
	await project.cleanup();
	process.env.NODE_ENV = savedNodeEnv;
	if (savedSecret === undefined) delete process.env.SENLY_WEBHOOK_SECRET;
	else process.env.SENLY_WEBHOOK_SECRET = savedSecret;
});

const run = (...args: string[]): Promise<CliRun> =>
	runMain(["clocks", ...args, "--cwd", project.dir]);

const stdoutJson = (result: CliRun): Record<string, unknown> =>
	JSON.parse(result.stdout);

interface ErrorDocument {
	status: string;
	reason: string;
	message: string;
	next: { command: string; argv: string[]; when: string }[];
	data: Record<string, unknown>;
	agent: unknown;
	retryable: boolean;
}

const stderrJson = (result: CliRun): ErrorDocument => {
	expect(result.stderr.trim().split("\n")).toHaveLength(1);
	return JSON.parse(result.stderr);
};

const FROZEN = Date.UTC(2030, 0, 31) / 1000;
const DAY = 86_400;

const clock = (overrides: Record<string, JsonValue> = {}): JsonValue => ({
	id: "clock_1",
	object: "test_clock",
	name: "Test clock",
	frozen_time: FROZEN,
	status: "READY",
	advance_target: null,
	failure: null,
	outcome_queue: [],
	created_at: FROZEN,
	updated_at: FROZEN,
	...overrides,
});

const apiError = (
	status: number,
	code: string,
	message: string,
	context: Record<string, JsonValue>,
	agent?: Record<string, JsonValue>,
): JsonValue => ({
	error: {
		type: "api_error",
		code,
		status,
		message,
		context,
		...(agent === undefined ? {} : { agent }),
	},
});

const clockApp = (
	handle: (route: string) => [number, JsonValue],
): Promise<DevApp> =>
	startDevApp((request, response) => {
		const [status, body] = handle(`${request.method} ${request.path}`);
		json(response, status, body);
	});

const routes = (target: DevApp): string[] =>
	target.requests.map((request) => `${request.method} ${request.path}`);

describe("clocks group", () => {
	it("prints its help with every subcommand and exits 0", async () => {
		const result = await runMain(["clocks"]);

		expect(result.code).toBe(0);
		expect(result.stderr).toBe("");
		expect(result.stdout).toContain(
			"Move test clock time forward and simulate payment outcomes",
		);
		for (const name of [
			"create",
			"list",
			"inspect",
			"advance",
			"outcomes",
			"pay",
			"delete",
		]) {
			expect(result.stdout).toMatch(new RegExp(`^\\s+${name}\\s`, "m"));
		}
	});

	it("prints the same help for clocks --help and help clocks", async () => {
		const flag = await runMain(["clocks", "--help"]);
		const word = await runMain(["help", "clocks"]);

		expect(flag.code).toBe(0);
		expect(word.code).toBe(0);
		expect(flag.stdout).toBe(word.stdout);
	});

	it.each<string[]>([
		["create"],
		["list"],
		["inspect"],
		["advance"],
		["outcomes", "add"],
		["pay"],
		["delete"],
	])(
		"parses every example of clocks %s against its options",
		async (...names) => {
			const { cmd } = await resolveCommand(main, ["clocks", ...names]);

			expect(cmd.examples?.length).toBeGreaterThanOrEqual(1);
			for (const example of cmd.examples ?? []) {
				const argv = splitCommand(example).slice(2);
				const resolved = await resolveCommand(main, argv);
				expect(resolved.unknown).toBeUndefined();
				expect(() =>
					parseCommand(resolved.cmd, resolved.path, resolved.rest),
				).not.toThrow();
			}
		},
	);

	it("uses the summary the root help lists for each subcommand", async () => {
		const { cmd } = await resolveCommand(main, ["clocks"]);

		for (const [name, entry] of Object.entries(cmd.commands ?? {})) {
			const loaded = await entry.load();
			expect(loaded.name).toBe(name);
			expect(loaded.summary).toBe(entry.summary);
		}
	});
});

describe("clocks create", () => {
	it("creates a clock at the given time and prints it as JSON", async () => {
		app = await clockApp((route) =>
			route === "POST /api/billing/test_clocks"
				? [201, clock()]
				: [404, apiError(404, "NOT_FOUND", route, {})],
		);

		const result = await run(
			"create",
			"--name",
			"Renewals",
			"--time",
			"2030-01-31",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(0);
		expect(stdoutJson(result)).toMatchObject({
			clock: { id: "clock_1" },
			outcome: "created",
			next: [{ command: expect.stringContaining("clocks advance clock_1") }],
		});
		expect(result.stderr).toBe("");
		expect(app.requests[0]?.body).toEqual({
			name: "Renewals",
			frozen_time: FROZEN,
		});
		expect(app.requests[0]?.headers.authorization).toBe(
			`Bearer ${tunnelEventsToken("s3cret")}`,
		);
	});

	it("prints only the bare clock id on stdout and the receipt on stderr", async () => {
		app = await clockApp(() => [201, clock()]);

		const result = await run("create", "--url", app.url);

		expect(result.code).toBe(0);
		expect(result.stdout).toBe("clock_1\n");
		expect(result.stderr).toContain("Created");
		expect(result.stderr).toContain("clock_1");
		expect(result.stderr).toContain("Creating the test clock…");
		expect(result.stderr).toContain(
			"npx @senly/cli clocks advance clock_1 --to 30d",
		);
		expect(result.stderr).toContain("test_clock_id clock_1");
	});

	it("exits 1 with the createSenly fix and the app's agent block when test clocks are off", async () => {
		const agent = {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; set testClocks: true in createSenly and NODE_ENV=development, then send the request again.",
		};
		app = await clockApp(() => [
			404,
			apiError(
				404,
				"TEST_CLOCKS_DISABLED",
				"Test clocks are turned off. Set `testClocks: true` in `createSenly` to use them.",
				{},
				agent,
			),
		]);

		const result = await run("create", "--url", app.url, "--json");

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		const doc = stderrJson(result);
		expect(doc).toMatchObject({
			status: "error",
			reason: "test_clocks_disabled",
			message: "Can't use test clocks. The app has them turned off.",
			data: {},
			agent,
		});
		expect(doc.next).toEqual([
			{
				command: `npx @senly/cli clocks create --url ${app.url}`,
				argv: ["npx", "@senly/cli", "clocks", "create", "--url", app.url],
				when: "Add it, restart the app with NODE_ENV=development, then run:",
			},
		]);
	});

	it.each(["production", "test", "staging", "unset"])(
		"refuses with NODE_ENV=%s without calling the app",
		async (nodeEnv) => {
			app = await clockApp(() => [201, clock()]);
			if (nodeEnv === "unset") delete process.env.NODE_ENV;
			else process.env.NODE_ENV = nodeEnv;

			const result = await run("create", "--url", app.url);

			expect(result.code).toBe(1);
			expect(result.stdout).toBe("");
			expect(result.stderr).toContain(
				"Can't use test clocks. They run only when NODE_ENV is development.",
			);
			expect(result.stderr).toMatch(new RegExp(`NODE_ENV\\s+${nodeEnv}`));
			expect(result.stderr).toContain(
				`NODE_ENV=development npx @senly/cli clocks create --url ${app.url}`,
			);
			expect(app.requests).toEqual([]);
		},
	);

	it("reports production_app in the JSON error", async () => {
		process.env.NODE_ENV = "production";
		app = await clockApp(() => [201, clock()]);

		const result = await run("create", "--url", app.url, "--json");

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(stderrJson(result)).toMatchObject({
			status: "error",
			reason: "production_app",
			data: { nodeEnv: "production" },
		});
	});

	it("rejects a --time it can't read with exit 2 before calling the app", async () => {
		app = await clockApp(() => [201, clock()]);

		const result = await run("create", "--time", "soon", "--url", app.url);

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("Can't read the time soon.");
		expect(result.stderr).toContain(
			"npx @senly/cli clocks create --time 2030-01-31",
		);
		expect(app.requests).toEqual([]);
	});

	it("fails an unknown option with exit 2 and one suggestion", async () => {
		app = await clockApp(() => [201, clock()]);

		const result = await run("create", "--nme", "x", "--url", app.url);

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain(
			"Unknown option --nme for npx @senly/cli clocks create.",
		);
		expect(result.stderr.match(/Did you mean/g)).toHaveLength(1);
		expect(result.stderr).toContain("--name");
		expect(app.requests).toEqual([]);
	});
});

describe("clocks advance", () => {
	it("sends frozen_time + 30 days for --to 30d and reports it as accepted", async () => {
		app = await clockApp((route) => {
			if (route === "GET /api/billing/test_clocks/clock_1")
				return [200, clock()];
			if (route === "POST /api/billing/test_clocks/clock_1/advance")
				return [200, clock({ status: "ADVANCING" })];
			return [404, apiError(404, "NOT_FOUND", route, {})];
		});

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"30d",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(0);
		expect(app.requests[1]?.body).toEqual({ to: FROZEN + 30 * DAY });
		expect(stdoutJson(result)).toMatchObject({
			clock: { status: "ADVANCING" },
			outcome: "accepted",
		});
	});

	it("prints the clock id on stdout and points at clocks inspect when the advance is only accepted", async () => {
		app = await clockApp(() => [200, clock({ status: "ADVANCING" })]);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"2030-02-15",
			"--url",
			app.url,
		);

		expect(result.code).toBe(0);
		expect(result.stdout).toBe("clock_1\n");
		expect(result.stderr).toContain("Accepted");
		expect(result.stderr).toContain("npx @senly/cli clocks inspect clock_1");
	});

	it("keeps the day of the month for --to 1m, clamped to the month's end", async () => {
		app = await clockApp((route) =>
			route === "GET /api/billing/test_clocks/clock_1"
				? [200, clock()]
				: [200, clock({ status: "ADVANCING" })],
		);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"1m",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(0);
		expect(app.requests[1]?.body).toEqual({ to: Date.UTC(2030, 1, 28) / 1000 });
	}, 60_000);

	it("adds --to 1m on the billing zone's calendar", async () => {
		const lateEvening = Date.UTC(2030, 0, 30, 21, 30) / 1000;
		app = await clockApp((route) =>
			route === "GET /api/billing/test_clocks/clock_1"
				? [200, clock({ frozen_time: lateEvening })]
				: [200, clock({ status: "ADVANCING" })],
		);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"1m",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(0);
		expect(app.requests[1]?.body).toEqual({
			to: Date.UTC(2030, 1, 27, 21, 30) / 1000,
		});
	}, 60_000);

	it("sends an ISO --to without reading the clock first", async () => {
		app = await clockApp(() => [200, clock({ status: "ADVANCING" })]);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"2030-02-15T12:00:00Z",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(0);
		expect(routes(app)).toEqual([
			"POST /api/billing/test_clocks/clock_1/advance",
		]);
		expect(app.requests[0]?.body).toEqual({
			to: Date.UTC(2030, 1, 15, 12) / 1000,
		});
	});

	it("rejects a --to it can't read as a usage error, before calling the app", async () => {
		app = await clockApp(() => [200, clock()]);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"30x",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		const doc = stderrJson(result);
		expect(doc).toMatchObject({
			status: "action_required",
			reason: "invalid_time",
			data: { option: "to", value: "30x" },
		});
		expect(doc.next[0]?.command).toBe(
			"npx @senly/cli clocks advance clock_1 --to 30d",
		);
		expect(app.requests).toEqual([]);
	});

	it("sends next_event for --next-event without reading the clock first", async () => {
		app = await clockApp(() => [
			200,
			clock({ status: "ADVANCING", advance_target: FROZEN + 30 * DAY }),
		]);

		const result = await run(
			"advance",
			"clock_1",
			"--next-event",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(0);
		expect(routes(app)).toEqual([
			"POST /api/billing/test_clocks/clock_1/advance",
		]);
		expect(app.requests[0]?.body).toEqual({ next_event: true });
	});

	it.each([[["--next-event", "--to", "30d"]], [[]]])(
		"rejects %j as a usage error before calling the app",
		async (flags) => {
			app = await clockApp(() => [200, clock()]);

			const result = await run(
				"advance",
				"clock_1",
				...flags,
				"--url",
				app.url,
				"--json",
			);

			expect(result.code).toBe(2);
			expect(stderrJson(result)).toMatchObject({
				reason: "invalid_arguments",
				data: { options: ["to", "next-event"] },
			});
			expect(app.requests).toEqual([]);
		},
	);

	it("exits 1 with a fix that advances to the latest allowed time when the advance is too far", async () => {
		const latest = FROZEN + 62 * DAY;
		app = await clockApp(() => [
			400,
			apiError(
				400,
				"TEST_CLOCK_ADVANCE_TOO_FAR",
				"This advance covers more than two billing periods. Advance to the latest allowed time, then advance again.",
				{
					test_clock_id: "clock_1",
					requested_to: FROZEN + 365 * DAY,
					latest_allowed_to: latest,
					limit: "two_billing_periods",
				},
			),
		]);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"2031-01-31",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		const latestIso = new Date(latest * 1000).toISOString();
		const doc = stderrJson(result);
		expect(doc).toMatchObject({
			status: "error",
			reason: "test_clock_advance_too_far",
			message:
				"Can't advance test clock clock_1. The time is more than two billing periods ahead.",
			data: { clock: "clock_1", latestAllowed: latestIso },
			agent: CLI_ERROR_AGENT.test_clock_advance_too_far,
		});
		expect(doc.next[0]?.command).toBe(
			`npx @senly/cli clocks advance clock_1 --to ${latestIso}`,
		);
	});

	it("shows the requested and latest allowed times in the human error", async () => {
		const latest = FROZEN + 62 * DAY;
		app = await clockApp(() => [
			400,
			apiError(400, "TEST_CLOCK_ADVANCE_TOO_FAR", "Too far.", {
				test_clock_id: "clock_1",
				requested_to: FROZEN + 365 * DAY,
				latest_allowed_to: latest,
			}),
		]);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"2031-01-31",
			"--url",
			app.url,
		);

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toMatch(/Latest allowed\s+2030-04-03T00:00:00\.000Z/);
		expect(result.stderr).toContain("Advance to the latest allowed time with:");
		expect(result.stderr).toMatch(
			/\n\n[^\n]*Advance to the latest allowed time with:\n {4}\S*npx @senly\/cli clocks advance clock_1 --to 2030-04-03T00:00:00\.000Z/,
		);
	});

	it("maps a backwards advance to test_clock_time_backwards", async () => {
		app = await clockApp(() => [
			400,
			apiError(400, "TEST_CLOCK_TIME_BACKWARDS", "Backwards.", {
				test_clock_id: "clock_1",
				frozen_time: FROZEN,
				requested_to: FROZEN - DAY,
			}),
		]);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"2030-01-30",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(1);
		expect(stderrJson(result)).toMatchObject({
			reason: "test_clock_time_backwards",
			data: {
				time: new Date(FROZEN * 1000).toISOString(),
				requested: new Date((FROZEN - DAY) * 1000).toISOString(),
			},
		});
	});

	it("maps an advancing clock to test_clock_advancing with the same command as the fix", async () => {
		const target = FROZEN + 3 * DAY;
		app = await clockApp(() => [
			409,
			apiError(409, "TEST_CLOCK_ADVANCING", "Advancing.", {
				test_clock_id: "clock_1",
				advance_target: target,
			}),
		]);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"2030-02-07",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(1);
		const doc = stderrJson(result);
		expect(doc).toMatchObject({
			reason: "test_clock_advancing",
			retryable: true,
		});
		expect(doc.next[0]?.command).toBe(
			`npx @senly/cli clocks advance clock_1 --to 2030-02-07 --url ${app.url}`,
		);
	});

	it("with --wait, returns the READY clock as advanced", async () => {
		const to = FROZEN + 7 * DAY;
		app = await clockApp((route) =>
			route === "POST /api/billing/test_clocks/clock_1/advance"
				? [200, clock({ status: "ADVANCING", advance_target: to })]
				: [200, clock({ frozen_time: to })],
		);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"2030-02-07",
			"--wait",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(0);
		expect(routes(app)).toEqual([
			"POST /api/billing/test_clocks/clock_1/advance",
			"GET /api/billing/test_clocks/clock_1",
		]);
		expect(stdoutJson(result)).toMatchObject({
			clock: { status: "READY", frozen_time: to },
			outcome: "advanced",
		});
	});

	it("with --wait, prints the Advanced receipt on stderr and the id on stdout", async () => {
		const to = FROZEN + 7 * DAY;
		app = await clockApp((route) =>
			route === "POST /api/billing/test_clocks/clock_1/advance"
				? [200, clock({ status: "ADVANCING", advance_target: to })]
				: [200, clock({ frozen_time: to })],
		);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"2030-02-07",
			"--wait",
			"--url",
			app.url,
		);

		expect(result.code).toBe(0);
		expect(result.stdout).toBe("clock_1\n");
		expect(result.stderr).toMatch(/Advanced\s+clock_1/);
		expect(result.stderr).not.toContain(
			"npx @senly/cli clocks inspect clock_1",
		);
	});

	it("with --wait, exits 1 with the clock's failure and a fix that resumes to the same time", async () => {
		const failedAt = FROZEN + 3 * DAY;
		app = await clockApp((route) =>
			route === "POST /api/billing/test_clocks/clock_1/advance"
				? [200, clock({ status: "ADVANCING" })]
				: [
						200,
						clock({
							status: "FAILED",
							frozen_time: failedAt,
							failure: {
								code: "TEST_CLOCK_ADVANCE_FAILED",
								message:
									"The test clock stopped at an event that failed. See the cause, fix it, and advance again to resume.",
								context: {
									test_clock_id: "clock_1",
									failed_at: failedAt,
									event: { type: "subscription_renewal", id: "sub_1" },
									cause: { code: "PLAN_NOT_FOUND", message: "Plan is gone." },
								},
							},
						}),
					],
		);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"2030-02-07",
			"--wait",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		const doc = stderrJson(result);
		expect(doc).toMatchObject({
			status: "error",
			reason: "test_clock_advance_failed",
			message:
				"Failed to advance test clock clock_1. It stopped at subscription_renewal sub_1.",
			data: { stoppedAt: new Date(failedAt * 1000).toISOString() },
			agent: CLI_ERROR_AGENT.test_clock_advance_failed,
		});
		expect(doc.next[0]?.command).toBe(
			`npx @senly/cli clocks advance clock_1 --to 2030-02-07T00:00:00.000Z --wait --url ${app.url}`,
		);
	});

	it("shows the failure cause in a labeled row", async () => {
		app = await clockApp((route) =>
			route === "POST /api/billing/test_clocks/clock_1/advance"
				? [200, clock({ status: "ADVANCING" })]
				: [
						200,
						clock({
							status: "FAILED",
							failure: {
								code: "TEST_CLOCK_ADVANCE_FAILED",
								message: "Failed.",
								context: {
									test_clock_id: "clock_1",
									failed_at: FROZEN,
									event: { type: "subscription_renewal", id: "sub_1" },
									cause: {
										code: "X",
										message: "Plan is gone.\u001B[31m red",
									},
								},
							},
						}),
					],
		);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"2030-02-07",
			"--wait",
			"--url",
			app.url,
		);

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toMatch(/Cause\s+Plan is gone\. red/);
		expect(result.stderr).not.toContain("\u001B[31m red");
	});

	it("with --wait, exits 1 after --timeout when the clock stays ADVANCING", async () => {
		app = await clockApp(() => [200, clock({ status: "ADVANCING" })]);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"2030-02-07",
			"--wait",
			"--timeout",
			"200ms",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		const doc = stderrJson(result);
		expect(doc).toMatchObject({
			status: "error",
			reason: "timeout",
			message:
				"Can't confirm whether test clock clock_1 finished advancing. It was still advancing after 200ms.",
			data: { clock: "clock_1", timeoutMs: 200 },
		});
		expect(doc.next[0]?.command).toBe("npx @senly/cli clocks inspect clock_1");
	});

	it("rejects a --timeout that isn't a duration above 0, before calling the app", async () => {
		app = await clockApp(() => [200, clock()]);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"30d",
			"--wait",
			"--timeout",
			"0",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(stderrJson(result)).toMatchObject({
			status: "action_required",
			reason: "invalid_duration",
		});
		expect(app.requests).toEqual([]);
	});

	it("reports an invalid --to and an invalid --timeout together", async () => {
		app = await clockApp(() => [200, clock()]);

		const result = await run(
			"advance",
			"clock_1",
			"--to",
			"30x",
			"--timeout",
			"soon",
			"--url",
			app.url,
		);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("2 options are invalid");
		expect(result.stderr).toMatch(/--to\s+30x isn't/);
		expect(result.stderr).toMatch(/--timeout\s+soon isn't/);
		expect(app.requests).toEqual([]);
	});

	it("fails a missing --to and --next-event with exit 2 naming both options", async () => {
		const result = await run("advance", "clock_1");

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("Send --to or --next-event");
	});

	it("fails a missing clock id with exit 2 naming the argument", async () => {
		const result = await run("advance", "--to", "30d");

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("Missing <clock>");
	});
});

describe("clocks outcomes add", () => {
	it("queues comma-separated outcomes of one kind", async () => {
		app = await clockApp(() => [
			200,
			clock({
				outcome_queue: [
					{ kind: "refund", outcome: "insufficient_funds" },
					{ kind: "refund", outcome: "success" },
				],
			}),
		]);

		const result = await run(
			"outcomes",
			"add",
			"clock_1",
			"insufficient_funds,success",
			"--kind",
			"refund",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(0);
		expect(routes(app)).toEqual([
			"POST /api/billing/test_clocks/clock_1/outcomes",
		]);
		expect(app.requests[0]?.body).toEqual({
			outcomes: [
				{ kind: "refund", outcome: "insufficient_funds" },
				{ kind: "refund", outcome: "success" },
			],
		});
		expect(stdoutJson(result)).toMatchObject({
			clock: { id: "clock_1" },
			outcome: "queued",
		});
	});

	it("queues payout outcomes with --kind payout", async () => {
		app = await clockApp(() => [
			200,
			clock({
				outcome_queue: [
					{ kind: "payout", outcome: "wrong_pin" },
					{ kind: "payout", outcome: "success" },
				],
			}),
		]);

		const result = await run(
			"outcomes",
			"add",
			"clock_1",
			"wrong_pin,success",
			"--kind",
			"payout",
			"--url",
			app.url,
		);

		expect(result.code).toBe(0);
		expect(app.requests[0]?.body).toEqual({
			outcomes: [
				{ kind: "payout", outcome: "wrong_pin" },
				{ kind: "payout", outcome: "success" },
			],
		});
		expect(result.stderr).toMatch(/Queued\s+2 payout outcomes\n/);
		expect(result.stderr).toMatch(/Queue\s+payout wrong_pin, payout success/);
	});

	it("prints the clock id on stdout and the queue on stderr", async () => {
		app = await clockApp(() => [
			200,
			clock({ outcome_queue: [{ kind: "payment", outcome: "success" }] }),
		]);

		const result = await run(
			"outcomes",
			"add",
			"clock_1",
			"success",
			"--url",
			app.url,
		);

		expect(result.code).toBe(0);
		expect(result.stdout).toBe("clock_1\n");
		expect(result.stderr).toMatch(/Queued\s+1 payment outcome\n/);
		expect(result.stderr).toMatch(/Queue\s+payment success/);
	});

	it("rejects an unknown --kind with exit 2 before calling the app", async () => {
		app = await clockApp(() => [200, clock()]);

		const result = await run(
			"outcomes",
			"add",
			"clock_1",
			"success",
			"--kind",
			"chargeback",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(stderrJson(result)).toMatchObject({
			status: "action_required",
			reason: "invalid_kind",
		});
		expect(app.requests).toEqual([]);
	});

	it("maps an unknown outcome to invalid_test_clock_outcome listing the allowed ones", async () => {
		app = await clockApp(() => [
			400,
			apiError(
				400,
				"INVALID_TEST_CLOCK_OUTCOME",
				"Unknown payment outcome. Use one of the allowed outcomes.",
				{
					outcome: "maybe",
					allowed: [
						"success",
						"insufficient_funds",
						"no_response",
						"cancelled",
						"wrong_pin",
					],
				},
			),
		]);

		const result = await run(
			"outcomes",
			"add",
			"clock_1",
			"maybe",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		const doc = stderrJson(result);
		expect(doc).toMatchObject({
			status: "action_required",
			reason: "invalid_test_clock_outcome",
			message: "Can't queue the payment outcome maybe.",
			data: {
				outcome: "maybe",
				allowed: [
					"success",
					"insufficient_funds",
					"no_response",
					"cancelled",
					"wrong_pin",
				],
			},
		});
		expect(doc.next[0]?.command).toBe(
			"npx @senly/cli clocks outcomes add clock_1 success",
		);
	});

	it("keeps --kind refund in the fix for an unknown refund outcome", async () => {
		app = await clockApp(() => [
			400,
			apiError(
				400,
				"INVALID_TEST_CLOCK_OUTCOME",
				"Unknown payment outcome. Use one of the allowed outcomes.",
				{ outcome: "maybe", allowed: ["success", "insufficient_funds"] },
			),
		]);

		const result = await run(
			"outcomes",
			"add",
			"clock_1",
			"maybe",
			"--kind",
			"refund",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(2);
		expect(stderrJson(result).next[0]?.command).toBe(
			"npx @senly/cli clocks outcomes add clock_1 success --kind refund",
		);
	});

	it("keeps --kind payout in the fix for an unknown payout outcome", async () => {
		app = await clockApp(() => [
			400,
			apiError(
				400,
				"INVALID_TEST_CLOCK_OUTCOME",
				"Unknown payment outcome. Use one of the allowed outcomes.",
				{ outcome: "maybe", allowed: ["success", "insufficient_funds"] },
			),
		]);

		const result = await run(
			"outcomes",
			"add",
			"clock_1",
			"maybe",
			"--kind",
			"payout",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(2);
		expect(stderrJson(result)).toMatchObject({
			message: "Can't queue the payout outcome maybe.",
			data: { kind: "payout" },
		});
		expect(stderrJson(result).next[0]?.command).toBe(
			"npx @senly/cli clocks outcomes add clock_1 success --kind payout",
		);
	});
});

describe("clocks pay", () => {
	const paid = {
		network: "mpesa",
		trans_id: "SIM123",
		accepted: true,
		provider_code: "0",
		matched: true,
		invoice_id: "in_1",
	};
	const args = [
		"pay",
		"clock_1",
		"--network",
		"mpesa",
		"--reference",
		"INV-0001",
		"--amount",
		"2500",
		"--payer",
		"+254708000001",
	];

	it("posts a simulated transfer to /test_clocks/:id/transfers with numeric amount", async () => {
		app = await clockApp(() => [200, paid]);

		const result = await run(
			...args,
			"--asset",
			"KES",
			"--attempt",
			"pat_1",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(0);
		expect(routes(app)).toEqual([
			"POST /api/billing/test_clocks/clock_1/transfers",
		]);
		expect(app.requests[0]?.body).toEqual({
			network: "mpesa",
			account: "INV-0001",
			amount: 2500,
			payer: "+254708000001",
			asset: "KES",
			attempt: "pat_1",
		});
		expect(stdoutJson(result)).toEqual({ payment: paid, outcome: "accepted" });
		expect(result.stderr).toBe("");
	});

	it("rejects --phone as an unknown flag", async () => {
		app = await clockApp(() => [200, paid]);

		const result = await run(
			"pay",
			"clock_1",
			"--network",
			"mpesa",
			"--reference",
			"INV-0001",
			"--amount",
			"2500",
			"--phone",
			"+254708000001",
			"--url",
			app.url,
		);

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("Unknown option --phone");
		expect(app.requests).toEqual([]);
	});

	it("prints the transaction id on stdout and the matched invoice on stderr", async () => {
		app = await clockApp(() => [200, paid]);

		const result = await run(...args, "--url", app.url);

		expect(result.code).toBe(0);
		expect(result.stdout).toBe("SIM123\n");
		expect(result.stderr).toMatch(/Sent\s+SIM123/);
		expect(result.stderr).toMatch(/Invoice\s+in_1/);
	});

	it("warns on stderr and reports rejected when validation rejects the payment", async () => {
		const rejected = { ...paid, accepted: false, provider_code: "C2B00012" };
		app = await clockApp(() => [200, rejected]);

		const human = await run(...args, "--url", app.url);
		const asJson = await run(...args, "--url", app.url, "--json");

		expect(human.code).toBe(0);
		expect(human.stdout).toBe("SIM123\n");
		expect(human.stderr).toContain(
			"Validation rejected the transfer with provider code C2B00012. No confirmation was sent.",
		);
		expect(stdoutJson(asJson)).toMatchObject({
			payment: rejected,
			outcome: "rejected",
			warnings: [{ reason: "payment_rejected" }],
		});
	});

	it("rejects an --amount that isn't a whole number above 0 before calling the app", async () => {
		app = await clockApp(() => [200, paid]);

		const result = await run(
			"pay",
			"clock_1",
			"--network",
			"mpesa",
			"--reference",
			"INV-0001",
			"--amount",
			"12.5",
			"--payer",
			"+254708000001",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(stderrJson(result)).toMatchObject({
			status: "action_required",
			reason: "invalid_amount",
		});
		expect(app.requests).toEqual([]);
	});

	it("maps an account from another clock to test_clock_account_not_on_clock", async () => {
		app = await clockApp(() => [
			409,
			apiError(409, "TEST_CLOCK_ACCOUNT_NOT_ON_CLOCK", "Not on clock.", {
				test_clock_id: "clock_1",
				account: "INV-0001",
				customer_id: "cus_9",
			}),
		]);

		const result = await run(...args, "--url", app.url, "--json");

		expect(result.code).toBe(1);
		expect(stderrJson(result)).toMatchObject({
			reason: "test_clock_account_not_on_clock",
			message: "Can't pay account INV-0001 on test clock clock_1.",
			data: { account: "INV-0001", customer: "cus_9" },
		});
	});

	it("names every missing option at once with exit 2", async () => {
		const result = await run("pay", "clock_1");

		expect(result.code).toBe(2);
		expect(result.stderr).toContain(
			"Missing --network, --amount, --reference, --payer",
		);
	});
});

describe("clocks list", () => {
	it("lists clocks with the limit as the array under clocks", async () => {
		app = await clockApp(() => [
			200,
			{ object: "list", data: [clock()], has_more: false },
		]);

		const result = await run(
			"list",
			"--limit",
			"5",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(0);
		expect(routes(app)).toEqual(["GET /api/billing/test_clocks?limit=5"]);
		expect(stdoutJson(result)).toEqual({ clocks: [clock()] });
		expect(result.stderr).toBe("");
	});

	it("prints a header and one tab-separated row per clock on a pipe", async () => {
		app = await clockApp(() => [
			200,
			{
				object: "list",
				data: [clock(), clock({ id: "clock_2", name: "Renewals" })],
				has_more: true,
			},
		]);

		const result = await run("list", "--limit", "2", "--url", app.url);

		expect(result.code).toBe(0);
		expect(result.stdout).toBe(
			[
				"id\tname\ttime\tstatus",
				"clock_1\tTest clock\t2030-01-31T00:00:00.000Z\tREADY",
				"clock_2\tRenewals\t2030-01-31T00:00:00.000Z\tREADY",
				"",
			].join("\n"),
		);
		expect(result.stderr).toContain("Showing the first 2 test clocks.");
	});

	it("exits 0 with No test clocks. and the create command when there are none", async () => {
		app = await clockApp(() => [
			200,
			{ object: "list", data: [], has_more: false },
		]);

		const human = await run("list", "--url", app.url);
		const asJson = await run("list", "--url", app.url, "--json");

		expect(human.code).toBe(0);
		expect(human.stdout).toBe("");
		expect(human.stderr).toContain("No test clocks.");
		expect(human.stderr).toContain("npx @senly/cli clocks create");
		expect(asJson.code).toBe(0);
		expect(stdoutJson(asJson)).toMatchObject({
			clocks: [],
			next: [{ command: "npx @senly/cli clocks create" }],
		});
	});

	it("rejects a --limit outside 1 to 100 with exit 2 before calling the app", async () => {
		app = await clockApp(() => [
			200,
			{ object: "list", data: [], has_more: false },
		]);

		const result = await run(
			"list",
			"--limit",
			"101",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(stderrJson(result)).toMatchObject({
			status: "action_required",
			reason: "invalid_limit",
		});
		expect(app.requests).toEqual([]);
	});

	it("exits 1 with app_unreachable and leaves stdout empty when the app is down", async () => {
		app = await clockApp(() => [200, clock()]);
		const { url } = app;
		await app.close();
		app = undefined;

		const result = await run("list", "--url", url, "--json");

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(stderrJson(result)).toMatchObject({
			status: "error",
			reason: "app_unreachable",
		});
	});
});

describe("clocks delete", () => {
	const deletable = (customers: number) =>
		clockApp((route) => {
			if (route.startsWith("GET /api/billing/test_clocks/")) {
				return [200, clock({ name: "acme-renewals" })];
			}
			if (route.startsWith("GET /api/billing/customers")) {
				return [
					200,
					{
						object: "list",
						data: Array.from({ length: customers }, (_, index) => ({
							id: `cus_${index}`,
						})),
						has_more: false,
						url: "/api/billing/customers",
					},
				];
			}
			return [200, { id: "clock_1", object: "test_clock", deleted: true }];
		});

	it("deletes with --yes and prints the clock id", async () => {
		app = await deletable(3);

		const human = await run("delete", "clock_1", "--url", app.url, "--yes");
		const asJson = await run(
			"delete",
			"clock_1",
			"--url",
			app.url,
			"--yes",
			"--json",
		);

		expect(human.code).toBe(0);
		expect(human.stdout).toBe("clock_1\n");
		expect(human.stderr).toMatch(/Deleted\s+clock_1/);
		expect(human.stderr).toMatch(/Customers\s+3 customers deleted/);
		expect(asJson.code).toBe(0);
		expect(stdoutJson(asJson)).toEqual({
			clock: { id: "clock_1", object: "test_clock", deleted: true },
			outcome: "deleted",
		});
		expect(routes(app)).toEqual([
			"GET /api/billing/test_clocks/clock_1",
			"GET /api/billing/customers?test_clock_id=clock_1&limit=100",
			"DELETE /api/billing/test_clocks/clock_1",
			"GET /api/billing/test_clocks/clock_1",
			"GET /api/billing/customers?test_clock_id=clock_1&limit=100",
			"DELETE /api/billing/test_clocks/clock_1",
		]);
	});

	it("needs --yes without a terminal and deletes nothing", async () => {
		app = await deletable(2);

		const json = await run("delete", "clock_1", "--url", app.url, "--json");

		expect(json.code).toBe(2);
		expect(json.stdout).toBe("");
		const doc = stderrJson(json);
		expect(doc).toMatchObject({
			status: "action_required",
			reason: "confirmation_required",
			data: {
				option: "--yes",
				effects: {
					clock: { id: "clock_1", name: "acme-renewals" },
					customers: 2,
				},
			},
		});
		expect(doc.next[0]?.command).toMatch(
			/clocks delete clock_1 --url \S+ --yes$/,
		);
		expect(routes(app).some((route) => route.startsWith("DELETE"))).toBe(false);

		const human = await run("delete", "clock_1", "--url", app.url);
		expect(human.code).toBe(2);
		expect(human.stderr).toMatch(/Customers\s+2/);
		expect(human.stderr).toContain(
			"Can't delete test clock acme-renewals without --yes in non-interactive mode.",
		);
	});

	it("shows the clock and its customer count and asks on a terminal", async () => {
		app = await deletable(1);
		const { prompts, asked } = fakePrompts([true]);

		const result = await runMain(
			["clocks", "delete", "clock_1", "--url", app.url, "--cwd", project.dir],
			{ terminal: true, prompts },
		);

		expect(result.code).toBe(0);
		expect(asked).toEqual([
			{
				kind: "confirm",
				message: "Delete test clock acme-renewals and 1 customer?",
			},
		]);
		expect(result.stderr).toMatch(/Name\s+acme-renewals/);
		expect(result.stderr).toMatch(/Customers\s+1 customer deleted/);
		expect(routes(app).at(-1)).toBe("DELETE /api/billing/test_clocks/clock_1");
	});

	it("exits 130 and deletes nothing when the answer is no", async () => {
		app = await deletable(1);
		const { prompts } = fakePrompts([false]);

		const result = await runMain(
			["clocks", "delete", "clock_1", "--url", app.url, "--cwd", project.dir],
			{ terminal: true, prompts },
		);

		expect(result.code).toBe(130);
		expect(result.stdout).toBe("");
		expect(routes(app).some((route) => route.startsWith("DELETE"))).toBe(false);
	});

	it("maps a missing clock to test_clock_not_found with exit 1", async () => {
		app = await clockApp(() => [
			404,
			apiError(
				404,
				"TEST_CLOCK_NOT_FOUND",
				"No test clock with this id. List clocks to find the right one.",
				{ test_clock_id: "clock_gone" },
			),
		]);

		const result = await run(
			"delete",
			"clock_gone",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(routes(app)).toEqual(["GET /api/billing/test_clocks/clock_gone"]);
		const doc = stderrJson(result);
		expect(doc).toMatchObject({
			status: "error",
			reason: "test_clock_not_found",
			message: "Couldn't find test clock clock_gone.",
		});
		expect(doc.next[0]?.command).toBe("npx @senly/cli clocks list");
	});

	it("maps a malformed clock id the API rejects to the missing-clock error", async () => {
		app = await clockApp(() => [
			400,
			{
				error: {
					type: "invalid_request_error",
					code: "VALIDATION_ERROR",
					status: 400,
					message: "id: Expected a Senly ID like clock_<uuid>.",
					param: "id",
					location: "path",
					errors: [
						{
							param: "id",
							location: "path",
							message: "id: Expected a Senly ID like clock_<uuid>.",
						},
					],
				},
			},
		]);

		const result = await run(
			"delete",
			"clock_gone",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(1);
		const doc = stderrJson(result);
		expect(doc).toMatchObject({
			reason: "test_clock_not_found",
			message: "Couldn't find test clock clock_gone.",
			agent: CLI_ERROR_AGENT.test_clock_not_found,
		});
		expect(doc.next[0]?.command).toBe("npx @senly/cli clocks list");
	});

	it("reports an unrecognized API failure as api_error with the app's message in a row", async () => {
		app = await clockApp(() => [
			500,
			{
				error: {
					code: "BOOM",
					message: "Database down at postgres://u:pw@h/db",
				},
			},
		]);

		const result = await run("delete", "clock_1", "--url", app.url);

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain(
			"Failed to complete the test clock request.",
		);
		expect(result.stderr).toMatch(
			/App said\s+Database down at postgres:\/\/u@h\/db/,
		);
		expect(result.stderr).not.toContain("pw@");
	});
});

describe("formatDuration", () => {
	it.each([
		[42, "42ms"],
		[200, "200ms"],
		[3400, "3.4s"],
		[5000, "5s"],
		[120_000, "2m"],
		[130_000, "2m 10s"],
	])("formats %dms as %s", (ms, text) => {
		expect(formatDuration(ms)).toBe(text);
	});
});
