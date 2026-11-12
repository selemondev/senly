import { tunnelEventsToken } from "@senly/core/security";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CLI_ERROR_AGENT } from "../../src/core/error-agents";
import { main, runCli } from "../../src/main";
import { useNpxRunner } from "../npx-runner";
import {
	type DevApp,
	type JsonValue,
	json,
	makeProject,
	startDevApp,
	type TestProject,
} from "./dev-app";

useNpxRunner();

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

let stdout: string[];
let stderr: string[];
let project: TestProject;
let app: DevApp | undefined;
const savedNodeEnv = process.env.NODE_ENV;

beforeEach(async () => {
	stdout = [];
	stderr = [];
	process.env.NODE_ENV = "development";
	project = await makeProject({ basePath: "/api/billing", secret: "s3cret" });
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
		stdout.push(String(chunk));
		return true;
	});
	vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
		stderr.push(String(chunk));
		return true;
	});
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new ExitCalled(Number(code));
	});
});

afterEach(async () => {
	vi.restoreAllMocks();
	await app?.close();
	app = undefined;
	await project.cleanup();
	process.env.NODE_ENV = savedNodeEnv;
});

const run = async (...args: string[]): Promise<number> => {
	try {
		await runCli(main, ["clock", ...args, "--cwd", project.dir]);
	} catch (error) {
		if (error instanceof ExitCalled) return error.code;
		throw error;
	}
	return -1;
};

const jsonOut = (): unknown => JSON.parse(stdout.join(""));
const err = (): string => stderr.join("");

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

describe("clock create", () => {
	it("creates a clock at the given time and prints it as JSON", async () => {
		app = await clockApp((route) =>
			route === "POST /api/billing/test_clocks"
				? [201, clock()]
				: [404, apiError(404, "NOT_FOUND", route, {})],
		);

		expect(
			await run(
				"create",
				"--name",
				"Renewals",
				"--time",
				"2030-01-31",
				"--url",
				app.url,
				"--json",
			),
		).toBe(0);
		expect(jsonOut()).toMatchObject({ ok: true, data: { id: "clock_1" } });
		expect(app.requests[0]?.body).toEqual({
			name: "Renewals",
			frozen_time: FROZEN,
		});
		expect(app.requests[0]?.headers.authorization).toBe(
			`Bearer ${tunnelEventsToken("s3cret")}`,
		);
	});

	it("exits 3 with the createSenly fix and the app's agent block when test clocks are off", async () => {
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

		expect(await run("create", "--url", app.url, "--json")).toBe(3);
		expect(jsonOut()).toEqual({
			ok: false,
			error: {
				code: "TEST_CLOCKS_DISABLED",
				message:
					"Test clocks are turned off. Set `testClocks: true` in `createSenly` to use them.",
				why: "testClocks is not set in createSenly.",
				fix: "Add testClocks: true to createSenly, then restart the app with NODE_ENV=development.",
				agent,
			},
		});
	});

	it.each(["production", "test", "staging", "unset"])(
		"refuses with NODE_ENV=%s without calling the app",
		async (nodeEnv) => {
			app = await clockApp(() => [201, clock()]);
			if (nodeEnv === "unset") delete process.env.NODE_ENV;
			else process.env.NODE_ENV = nodeEnv;

			expect(await run("create", "--url", app.url)).toBe(3);
			expect(err()).toContain("clock only runs in development");
			expect(app.requests).toEqual([]);
		},
	);
});

describe("clock advance", () => {
	it("sends frozen_time + 30 days for --to 30d", async () => {
		app = await clockApp((route) => {
			if (route === "GET /api/billing/test_clocks/clock_1")
				return [200, clock()];
			if (route === "POST /api/billing/test_clocks/clock_1/advance")
				return [200, clock({ status: "ADVANCING" })];
			return [404, apiError(404, "NOT_FOUND", route, {})];
		});

		expect(
			await run(
				"advance",
				"clock_1",
				"--to",
				"30d",
				"--url",
				app.url,
				"--json",
			),
		).toBe(0);
		expect(app.requests[1]?.body).toEqual({ to: FROZEN + 30 * DAY });
		expect(jsonOut()).toMatchObject({
			ok: true,
			data: { status: "ADVANCING" },
		});
	});

	it("keeps the day of the month for --to 1m, clamped to the month's end", async () => {
		app = await clockApp((route) =>
			route === "GET /api/billing/test_clocks/clock_1"
				? [200, clock()]
				: [200, clock({ status: "ADVANCING" })],
		);

		expect(
			await run("advance", "clock_1", "--to", "1m", "--url", app.url, "--json"),
		).toBe(0);
		expect(app.requests[1]?.body).toEqual({ to: Date.UTC(2030, 1, 28) / 1000 });
	});

	it("adds --to 1m on the billing zone's calendar", async () => {
		const lateEvening = Date.UTC(2030, 0, 30, 21, 30) / 1000;
		app = await clockApp((route) =>
			route === "GET /api/billing/test_clocks/clock_1"
				? [200, clock({ frozen_time: lateEvening })]
				: [200, clock({ status: "ADVANCING" })],
		);

		expect(
			await run("advance", "clock_1", "--to", "1m", "--url", app.url, "--json"),
		).toBe(0);
		expect(app.requests[1]?.body).toEqual({
			to: Date.UTC(2030, 1, 27, 21, 30) / 1000,
		});
	});

	it("sends an ISO --to without reading the clock first", async () => {
		app = await clockApp(() => [200, clock({ status: "ADVANCING" })]);

		expect(
			await run(
				"advance",
				"clock_1",
				"--to",
				"2030-02-15T12:00:00Z",
				"--url",
				app.url,
				"--json",
			),
		).toBe(0);
		expect(routes(app)).toEqual([
			"POST /api/billing/test_clocks/clock_1/advance",
		]);
		expect(app.requests[0]?.body).toEqual({
			to: Date.UTC(2030, 1, 15, 12) / 1000,
		});
	});

	it("rejects a --to it can't read as a usage error, before calling the app", async () => {
		app = await clockApp(() => [200, clock()]);

		expect(
			await run(
				"advance",
				"clock_1",
				"--to",
				"30x",
				"--url",
				app.url,
				"--json",
			),
		).toBe(2);
		expect(jsonOut()).toMatchObject({
			ok: false,
			error: {
				code: "INVALID_TIME",
				fix: "npx @senly/cli clock advance <id> --to 30d",
			},
		});
		expect(app.requests).toEqual([]);
	});

	it("exits 2 with a fix that advances to the latest allowed time when the advance is too far", async () => {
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

		expect(
			await run(
				"advance",
				"clock_1",
				"--to",
				"2031-01-31",
				"--url",
				app.url,
				"--json",
			),
		).toBe(2);
		const latestIso = new Date(latest * 1000).toISOString();
		expect(jsonOut()).toEqual({
			ok: false,
			error: {
				code: "TEST_CLOCK_ADVANCE_TOO_FAR",
				message:
					"This advance covers more than two billing periods. Advance to the latest allowed time, then advance again.",
				why: `The latest allowed time is ${latestIso}.`,
				fix: `npx @senly/cli clock advance clock_1 --to ${latestIso}`,
				agent: CLI_ERROR_AGENT.TEST_CLOCK_ADVANCE_TOO_FAR,
			},
		});
	});

	it("with --wait, returns the READY clock", async () => {
		const to = FROZEN + 7 * DAY;
		app = await clockApp((route) =>
			route === "POST /api/billing/test_clocks/clock_1/advance"
				? [200, clock({ status: "ADVANCING", advance_target: to })]
				: [200, clock({ frozen_time: to })],
		);

		expect(
			await run(
				"advance",
				"clock_1",
				"--to",
				"2030-02-07",
				"--wait",
				"--url",
				app.url,
				"--json",
			),
		).toBe(0);
		expect(routes(app)).toEqual([
			"POST /api/billing/test_clocks/clock_1/advance",
			"GET /api/billing/test_clocks/clock_1",
		]);
		expect(jsonOut()).toMatchObject({
			ok: true,
			data: { status: "READY", frozen_time: to },
		});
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

		expect(
			await run(
				"advance",
				"clock_1",
				"--to",
				"2030-02-07",
				"--wait",
				"--url",
				app.url,
				"--json",
			),
		).toBe(1);
		expect(jsonOut()).toMatchObject({
			ok: false,
			error: {
				code: "TEST_CLOCK_ADVANCE_FAILED",
				why: `It stopped at subscription_renewal sub_1 (${new Date(failedAt * 1000).toISOString()}): Plan is gone.`,
				agent: CLI_ERROR_AGENT.TEST_CLOCK_ADVANCE_FAILED,
			},
		});
		expect(JSON.stringify(jsonOut())).toContain(
			"npx @senly/cli clock advance clock_1 --to 2030-02-07T00:00:00.000Z --wait",
		);
	});

	it("with --wait, exits 1 after --timeout when the clock stays ADVANCING", async () => {
		app = await clockApp(() => [200, clock({ status: "ADVANCING" })]);

		expect(
			await run(
				"advance",
				"clock_1",
				"--to",
				"2030-02-07",
				"--wait",
				"--timeout",
				"0.2",
				"--url",
				app.url,
				"--json",
			),
		).toBe(1);
		expect(jsonOut()).toMatchObject({
			ok: false,
			error: {
				code: "TEST_CLOCK_WAIT_TIMEOUT",
				message: "clock_1 is still advancing after 0.2s",
				why: expect.stringContaining(
					"no worker is processing the test-clock-advance queue",
				),
				fix: expect.stringContaining(
					"check that a Senly worker processing the test-clock-advance queue is running",
				),
			},
		});
	});

	it("rejects a --timeout that isn't a number of seconds above 0, before calling the app", async () => {
		app = await clockApp(() => [200, clock()]);

		expect(
			await run(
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
			),
		).toBe(2);
		expect(jsonOut()).toMatchObject({
			ok: false,
			error: { code: "INVALID_TIMEOUT" },
		});
		expect(app.requests).toEqual([]);
	});
});

describe("clock outcomes, paybill, list and delete", () => {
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

		expect(
			await run(
				"outcomes",
				"clock_1",
				"insufficient_funds,success",
				"--kind",
				"refund",
				"--url",
				app.url,
				"--json",
			),
		).toBe(0);
		expect(routes(app)).toEqual([
			"POST /api/billing/test_clocks/clock_1/outcomes",
		]);
		expect(app.requests[0]?.body).toEqual({
			outcomes: [
				{ kind: "refund", outcome: "insufficient_funds" },
				{ kind: "refund", outcome: "success" },
			],
		});
	});

	it("maps an unknown outcome to a usage error listing the allowed ones", async () => {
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

		expect(
			await run("outcomes", "clock_1", "maybe", "--url", app.url, "--json"),
		).toBe(2);
		expect(jsonOut()).toMatchObject({
			ok: false,
			error: {
				code: "INVALID_TEST_CLOCK_OUTCOME",
				why: "maybe isn't one of: success, insufficient_funds, no_response, cancelled, wrong_pin.",
				fix: "npx @senly/cli clock outcomes clock_1 success",
			},
		});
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

		expect(
			await run(
				"outcomes",
				"clock_1",
				"maybe",
				"--kind",
				"refund",
				"--url",
				app.url,
				"--json",
			),
		).toBe(2);
		expect(jsonOut()).toMatchObject({
			ok: false,
			error: {
				code: "INVALID_TEST_CLOCK_OUTCOME",
				fix: "npx @senly/cli clock outcomes clock_1 success --kind refund",
			},
		});
	});

	it("sends a paybill payment with a numeric amount", async () => {
		app = await clockApp(() => [
			200,
			{
				trans_id: "SIM123",
				accepted: true,
				result_code: "0",
				matched: true,
				invoice_id: "in_1",
			},
		]);

		expect(
			await run(
				"paybill",
				"clock_1",
				"--account",
				"INV-0001",
				"--amount",
				"2500",
				"--phone",
				"254708000001",
				"--url",
				app.url,
				"--json",
			),
		).toBe(0);
		expect(app.requests[0]?.body).toEqual({
			account: "INV-0001",
			amount: 2500,
			phone: "254708000001",
		});
		expect(jsonOut()).toEqual({
			ok: true,
			data: {
				trans_id: "SIM123",
				accepted: true,
				result_code: "0",
				matched: true,
				invoice_id: "in_1",
			},
		});
	});

	it("lists clocks with the limit", async () => {
		app = await clockApp(() => [
			200,
			{ object: "list", data: [clock()], has_more: false },
		]);

		expect(await run("list", "--limit", "5", "--url", app.url, "--json")).toBe(
			0,
		);
		expect(routes(app)).toEqual(["GET /api/billing/test_clocks?limit=5"]);
	});

	it("deletes with DELETE and maps a missing clock to exit 1", async () => {
		app = await clockApp(() => [
			404,
			apiError(
				404,
				"TEST_CLOCK_NOT_FOUND",
				"No test clock with this id. List clocks to find the right one.",
				{ test_clock_id: "clock_gone" },
			),
		]);

		expect(await run("delete", "clock_gone", "--url", app.url, "--json")).toBe(
			1,
		);
		expect(routes(app)).toEqual(["DELETE /api/billing/test_clocks/clock_gone"]);
		expect(jsonOut()).toMatchObject({
			ok: false,
			error: { code: "TEST_CLOCK_NOT_FOUND", fix: "npx @senly/cli clock list" },
		});
	});

	it("maps a malformed clock id the API rejects to the missing-clock message", async () => {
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

		expect(await run("delete", "clock_gone", "--url", app.url, "--json")).toBe(
			1,
		);
		expect(jsonOut()).toMatchObject({
			ok: false,
			error: {
				code: "VALIDATION_ERROR",
				agent: CLI_ERROR_AGENT.TEST_CLOCK_NOT_FOUND,
				why: "There is no test clock clock_gone, or it was deleted.",
				fix: "npx @senly/cli clock list",
			},
		});
	});
});
