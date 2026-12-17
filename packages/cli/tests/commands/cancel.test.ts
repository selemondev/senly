import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyPlan } from "../../src/commands/migrate";
import { beginRun, cancelError } from "../../src/core/abort";
import { main, runCli } from "../../src/main";
import { useNpxRunner } from "../npx-runner";
import { runMain, silentTelemetry } from "../support/cli";
import {
	CONNECTED,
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

let project: TestProject;
let app: DevApp | undefined;
const savedNodeEnv = process.env.NODE_ENV;
const savedSecret = process.env.SENLY_SECRET;

beforeEach(async () => {
	process.env.NODE_ENV = "development";
	delete process.env.SENLY_SECRET;
	project = await makeProject({ basePath: "/api/billing", secret: "s3cret" });
});

afterEach(async () => {
	vi.restoreAllMocks();
	await app?.close();
	app = undefined;
	await project.cleanup();
	process.env.NODE_ENV = savedNodeEnv;
	if (savedSecret === undefined) delete process.env.SENLY_SECRET;
	else process.env.SENLY_SECRET = savedSecret;
});

const FROZEN = Date.UTC(2030, 0, 31) / 1000;

const clock = (status: "READY" | "ADVANCING"): JsonValue => ({
	id: "clock_1",
	object: "test_clock",
	name: "Test clock",
	frozen_time: FROZEN,
	status,
	advance_target: status === "ADVANCING" ? FROZEN + 86_400 : null,
	failure: null,
	outcome_queue: [],
	created_at: FROZEN,
	updated_at: FROZEN,
});

interface Running {
	done: Promise<number>;
	err: () => string;
}

const start = (argv: string[]): Running => {
	const stderr: string[] = [];
	vi.spyOn(process.stdout, "write").mockImplementation(() => true);
	vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
		stderr.push(String(chunk));
		return true;
	});
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new ExitCalled(Number(code));
	});
	const terminal = { isTTY: false, columns: 80 };
	const done = (async (): Promise<number> => {
		try {
			await runCli(main, [...argv, "--cwd", project.dir, "--json"], {
				telemetry: silentTelemetry,
				mode: {
					env: {
						SENLY_RUNTIME: process.versions.bun === undefined ? "node" : "bun",
					},
					stdin: terminal,
					stdout: terminal,
					stderr: terminal,
				},
			});
			return -1;
		} catch (error) {
			if (error instanceof ExitCalled) return error.code;
			throw error;
		}
	})();
	return { done, err: () => stderr.join("") };
};

const errorDocument = (running: Running): Record<string, JsonValue> =>
	JSON.parse(running.err().trim().split("\n").at(-1) ?? "");

const waitForRequest = (target: DevApp, method: string, path: string) =>
	vi.waitFor(
		() =>
			expect(
				target.requests.some(
					(request) => request.method === method && request.path === path,
				),
			).toBe(true),
		{ timeout: 10_000 },
	);

describe("cancel", () => {
	it("exits 130 on Ctrl+C and says nothing changed after a read", async () => {
		app = await startDevApp((_request, response) => {
			json(response, 200, clock("ADVANCING"));
		});
		const running = start([
			"clocks",
			"inspect",
			"clock_1",
			"--wait",
			"--url",
			app.url,
		]);
		await waitForRequest(app, "GET", "/api/billing/test_clocks/clock_1");

		process.emit("SIGINT");

		expect(await running.done).toBe(130);
		expect(errorDocument(running)).toMatchObject({
			reason: "canceled",
			message: "Canceled. Nothing was changed.",
		});
	});

	it("exits 143 on SIGTERM", async () => {
		app = await startDevApp((_request, response) => {
			json(response, 200, clock("ADVANCING"));
		});
		const running = start([
			"clocks",
			"inspect",
			"clock_1",
			"--wait",
			"--url",
			app.url,
		]);
		await waitForRequest(app, "GET", "/api/billing/test_clocks/clock_1");

		process.emit("SIGTERM");

		expect(await running.done).toBe(143);
		expect(errorDocument(running)).toMatchObject({
			reason: "terminated",
			message: "Terminated. Nothing was changed.",
		});
	});

	it("names the clock and the inspect command when the advance request is in flight", async () => {
		app = await startDevApp((request, response) => {
			if (request.method === "GET") return json(response, 200, clock("READY"));
		});
		const running = start([
			"clocks",
			"advance",
			"clock_1",
			"--to",
			"30d",
			"--url",
			app.url,
		]);
		await waitForRequest(
			app,
			"POST",
			"/api/billing/test_clocks/clock_1/advance",
		);

		process.emit("SIGINT");

		expect(await running.done).toBe(130);
		expect(errorDocument(running)).toMatchObject({
			reason: "canceled",
			message:
				"Canceled. The request was sent, so the app may have changed test clock clock_1.",
			next: [{ command: "npx @senly/cli clocks inspect clock_1" }],
			data: { clock: "clock_1" },
		});
	});

	it("says the clock continues to advance once the app accepted the advance", async () => {
		app = await startDevApp((_request, response) => {
			json(response, 200, clock("ADVANCING"));
		});
		const running = start([
			"clocks",
			"advance",
			"clock_1",
			"--to",
			"2030-02-15",
			"--wait",
			"--url",
			app.url,
		]);
		await vi.waitFor(
			() =>
				expect(
					app?.requests.filter((request) => request.method === "GET").length,
				).toBeGreaterThanOrEqual(1),
			{ timeout: 10_000 },
		);
		await waitForRequest(
			app,
			"POST",
			"/api/billing/test_clocks/clock_1/advance",
		);
		await new Promise((resolve) => setTimeout(resolve, 50));

		process.emit("SIGINT");

		expect(await running.done).toBe(130);
		expect(errorDocument(running)).toMatchObject({
			reason: "canceled",
			message: "Canceled. Test clock clock_1 continues to advance.",
			next: [{ command: "npx @senly/cli clocks inspect clock_1" }],
		});
	});

	it("exits 129 on SIGHUP", async () => {
		app = await startDevApp((_request, response) => {
			json(response, 200, clock("ADVANCING"));
		});
		const running = start([
			"clocks",
			"inspect",
			"clock_1",
			"--wait",
			"--url",
			app.url,
		]);
		await waitForRequest(app, "GET", "/api/billing/test_clocks/clock_1");

		process.emit("SIGHUP");

		expect(await running.done).toBe(129);
		expect(errorDocument(running)).toMatchObject({
			reason: "hangup",
			message: "Disconnected. Nothing was changed.",
		});
	});

	it("lists the statements a canceled MySQL migration committed", async () => {
		const run = beginRun();
		const sent: string[] = [];
		const query = async (sql: string): Promise<{ rows: [] }> => {
			sent.push(sql);
			if (sent.length === 3) await new Promise<never>(() => {});
			return { rows: [] };
		};
		void applyPlan(
			"mysql",
			query,
			[],
			[
				{ sql: "create table a (id int)", table: "a", kind: "create" },
				{ sql: "create table b (id int)", table: "b", kind: "create" },
				{ sql: "create table c (id int)", table: "c", kind: "create" },
			],
			"npx @senly/cli migrate",
		);
		await vi.waitFor(() => expect(sent).toHaveLength(3), { timeout: 10_000 });

		const error = cancelError(run.controller.signal);
		run.end();

		expect(error.message).toBe(
			"Canceled. 2 of 3 changes were committed. The running statement may have committed too, so check with migrate.",
		);
		expect(error.rows).toEqual([
			["Committed", "create table a (id int)"],
			["Committed", "create table b (id int)"],
		]);
		expect(error.fix?.command).toBe("npx @senly/cli migrate");
		expect(error.data).toEqual({ applied: 2, total: 3 });
	});
});

describe("app version check", () => {
	const installCore = async (version: string): Promise<void> => {
		const dir = join(project.dir, "node_modules", "@senly", "core");
		await mkdir(dir, { recursive: true });
		await writeFile(
			join(dir, "package.json"),
			JSON.stringify({ name: "@senly/core", version }),
		);
	};

	it.each([
		["clocks", ["clocks", "list"], "clocks list"],
		["listen", ["listen"], "listen"],
		["trigger", ["trigger", "payment.cancelled"], "trigger payment.cancelled"],
	])(
		"fails %s on a major mismatch with the command pinned to the app's version",
		async (_name, argv, tail) => {
			await installCore("9.1.0");
			app = await startDevApp((request, response) => {
				if (request.path.endsWith("/tunnel/status"))
					return json(response, 200, CONNECTED);
				json(response, 200, {});
			});

			const result = await runMain(
				[...argv, "--cwd", project.dir, "--url", app.url, "--json"],
				{ env: { NODE_ENV: "development" } },
			);

			expect(result.code).toBe(1);
			const document = JSON.parse(result.stderr.trim());
			expect(document).toMatchObject({
				reason: "version_mismatch",
				data: { app: "9.1.0" },
			});
			expect(document.next[0].command).toContain(
				`npx @senly/cli@9.1.0 ${tail}`,
			);
			expect(
				app.requests.filter((request) => request.method !== "GET"),
			).toEqual([]);
		},
	);

	it("lets a command through when the majors match", async () => {
		await installCore("0.7.0");
		app = await startDevApp((_request, response) => {
			json(response, 200, { data: [], has_more: false });
		});

		const result = await runMain(
			["clocks", "list", "--cwd", project.dir, "--url", app.url, "--json"],
			{ env: { NODE_ENV: "development" } },
		);

		expect(result.code).toBe(0);
	});
});
