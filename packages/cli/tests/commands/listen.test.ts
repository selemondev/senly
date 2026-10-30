import type { CliCommandProperties } from "@senly/telemetry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CliTelemetry } from "../../src/core/telemetry";
import { main, runCli } from "../../src/main";
import { useNpxRunner } from "../npx-runner";
import {
	CONNECTED,
	type DevApp,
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
const savedSecret = process.env.SENLY_WEBHOOK_SECRET;

beforeEach(async () => {
	stdout = [];
	stderr = [];
	delete process.env.SENLY_WEBHOOK_SECRET;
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
	vi.unstubAllEnvs();
	await app?.close();
	app = undefined;
	await project.cleanup();
	if (savedSecret === undefined) delete process.env.SENLY_WEBHOOK_SECRET;
	else process.env.SENLY_WEBHOOK_SECRET = savedSecret;
});

const run = async (...args: string[]): Promise<number> => {
	try {
		await runCli(main, ["listen", "--cwd", project.dir, ...args]);
	} catch (error) {
		if (error instanceof ExitCalled) return error.code;
		throw error;
	}
	return -1;
};

const out = (): string => stdout.join("");
const err = (): string => stderr.join("");

const frame = (
	type: string,
	data: { id: string; at: string } & Record<string, string | number>,
): string =>
	`id: ${data.id}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

const streamingApp = (frames: string[]) =>
	startDevApp((request, response) => {
		if (request.path === "/api/billing/tunnel/status")
			return json(response, 200, CONNECTED);
		if (request.path === "/api/billing/tunnel/events") {
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write(": keepalive 1\n\n");
			for (const text of frames) response.write(text);
			return;
		}
		json(response, 404, {});
	});

describe("listen", () => {
	it("names the tunnel keys to set when the plugin reports the tunnel off", async () => {
		app = await startDevApp((_request, response) =>
			json(response, 200, { state: "disabled" }),
		);

		expect(await run("--url", app.url)).toBe(1);
		expect(err()).toContain("The tunnel isn't enabled");
		const fix = err().slice(err().indexOf("fix:"));
		for (const key of [
			"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID",
			"SENLY_TUNNEL_CLOUDFLARE_TOKEN",
			"SENLY_TUNNEL_CLOUDFLARE_HOSTNAME",
		])
			expect(fix).toContain(key);
		// init --tunnel only answers "Already set up" once the plugin is in the config.
		expect(fix).not.toContain("init --tunnel");
		expect(app.requests.map((request) => request.path)).toEqual([
			"/api/billing/tunnel/status",
		]);
	});

	it("points to init --tunnel when the app has no tunnel route", async () => {
		app = await startDevApp((_request, response) => json(response, 404, {}));

		expect(await run("--url", app.url)).toBe(1);
		expect(err()).toContain("fix: npx @senly/cli init --tunnel");
	});

	it("prints a failed check once, as the error", async () => {
		app = await startDevApp((_request, response) => json(response, 404, {}));

		expect(await run("--url", app.url)).toBe(1);
		const printed = out() + err();
		expect(printed.split("Checking the tunnel").length - 1).toBeLessThanOrEqual(
			1,
		);
		expect(err().split("The tunnel isn't enabled").length - 1).toBe(1);
	});

	it("explains a tunnel error with the app's message", async () => {
		app = await startDevApp((_request, response) =>
			json(response, 200, { state: "error", message: "token rejected" }),
		);

		expect(await run("--url", app.url)).toBe(1);
		expect(err()).toContain("token rejected");
	});

	it("tells you to start the app, then rerun with the same --url, when nothing answers", async () => {
		app = await startDevApp(() => {});
		const { url } = app;
		await app.close();
		app = undefined;

		expect(await run("--url", url)).toBe(1);
		expect(err()).toContain(`Couldn't reach your app at ${url}`);
		expect(err()).toContain(
			`fix: start your dev server, then run npx @senly/cli listen --url ${url}`,
		);
	});

	it("says why localhost didn't answer", async () => {
		app = await startDevApp(() => {});
		const port = new URL(app.url).port;
		await app.close();
		app = undefined;

		// Node tries ::1 and 127.0.0.1 for localhost and reports both failures in one AggregateError with no message.
		expect(await run("--url", `http://localhost:${port}`, "--json")).toBe(1);
		const { error } = JSON.parse(out());
		expect(error.code).toBe("APP_UNREACHABLE");
		expect(error.why.trim()).not.toBe("");
	});

	it("asks for a URL when the config has none", async () => {
		const saved = process.env.SENLY_URL;
		delete process.env.SENLY_URL;
		try {
			expect(await run()).toBe(2);
			expect(err()).toContain(
				"fix: npx @senly/cli listen --url http://localhost:3000",
			);
		} finally {
			if (saved !== undefined) process.env.SENLY_URL = saved;
		}
	});

	it("needs the instance secret before streaming", async () => {
		await project.cleanup();
		project = await makeProject({ basePath: "/api/billing" });
		app = await streamingApp([]);

		expect(await run("--url", app.url)).toBe(1);
		expect(err()).toContain("SENLY_WEBHOOK_SECRET");
		expect(app.requests.map((request) => request.path)).toEqual([
			"/api/billing/tunnel/status",
		]);
	});

	it("ignores WEBHOOK_SECRET, which the app never reads", async () => {
		vi.stubEnv("WEBHOOK_SECRET", "another-service");
		await project.cleanup();
		project = await makeProject({ basePath: "/api/billing" });
		app = await streamingApp([]);

		expect(await run("--url", app.url)).toBe(1);
		expect(err()).toContain("No instance secret found");
		expect(app.requests.map((request) => request.path)).toEqual([
			"/api/billing/tunnel/status",
		]);
	});

	it("explains a rejected secret", async () => {
		app = await startDevApp((request, response) => {
			if (request.path === "/api/billing/tunnel/status")
				return json(response, 200, CONNECTED);
			json(response, 401, {
				error: {
					code: "TUNNEL_EVENTS_UNAUTHORIZED",
					message: "Missing or invalid instance secret.",
				},
			});
		});

		expect(await run("--url", app.url)).toBe(1);
		expect(err()).toContain("Your app rejected the instance secret");
	});

	it("prints the callback URL, streams one line per event and stops on Ctrl+C", async () => {
		process.env.SENLY_WEBHOOK_SECRET = "from-env";
		await project.cleanup();
		project = await makeProject({ basePath: "/api/billing" });
		app = await streamingApp([
			frame("payment.callback_received", {
				id: "evt_1",
				at: "2026-10-06T09:15:02.000Z",
				latencyMs: 85,
			}),
			frame("payment.succeeded", {
				id: "evt_2",
				at: "2026-10-06T09:15:03.000Z",
				amount: 150000,
				currency: "KES",
				reference: "QJK3H2L9XY",
				latencyMs: 2400,
			}),
		]);

		const exit = run("--url", app.url);
		await vi.waitFor(() => expect(out()).toContain("QJK3H2L9XY"));
		process.emit("SIGINT");

		expect(await exit).toBe(0);
		expect(out()).toContain(
			"https://pay-dev.example.com/api/billing/payment_intents/callback",
		);
		expect(out()).toMatch(
			/\d{2}:\d{2}:\d{2} +payment\.callback_received +85ms/,
		);
		expect(out()).toMatch(
			/\d{2}:\d{2}:\d{2} +payment\.succeeded +KES 1,500\.00 +QJK3H2L9XY +2\.4s/,
		);
		expect(out()).toContain("Stopped listening");
		const events = app.requests.find(
			(request) => request.path === "/api/billing/tunnel/events",
		);
		expect(events?.headers.authorization).toBe("Bearer from-env");
		expect(events?.headers.accept).toBe("text/event-stream");
	});

	it("prints one JSON document per event with --json", async () => {
		app = await streamingApp([
			frame("payment.cancelled", {
				id: "evt_3",
				at: "2026-10-06T09:16:00.000Z",
				amount: 100,
				currency: "KES",
			}),
		]);

		const exit = run("--url", app.url, "--json");
		await vi.waitFor(() => expect(out()).toContain("evt_3"));
		process.emit("SIGINT");

		expect(await exit).toBe(0);
		const documents = out()
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(documents).toEqual([
			{
				ok: true,
				data: {
					event: "listening",
					callbackUrl:
						"https://pay-dev.example.com/api/billing/payment_intents/callback",
				},
			},
			{
				ok: true,
				data: {
					event: "payment.cancelled",
					id: "evt_3",
					at: "2026-10-06T09:16:00.000Z",
					amount: 100,
					currency: "KES",
				},
			},
		]);
		expect(
			app.requests.find(
				(request) => request.path === "/api/billing/tunnel/events",
			)?.headers.authorization,
		).toBe("Bearer s3cret");
	});

	it("reports a dropped stream", async () => {
		app = await startDevApp((request, response) => {
			if (request.path === "/api/billing/tunnel/status")
				return json(response, 200, CONNECTED);
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.end();
		});

		expect(await run("--url", app.url)).toBe(1);
		expect(err()).toContain("Lost the connection to your app");
		expect(err()).toContain("fix: npx @senly/cli listen");
	});

	it("builds the callback URL without a double slash when the base path is /", async () => {
		await project.cleanup();
		project = await makeProject({ basePath: "/", secret: "s3cret" });
		app = await startDevApp((request, response) => {
			if (request.path === "/tunnel/status")
				return json(response, 200, CONNECTED);
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write(": keepalive 1\n\n");
		});

		const exit = run("--url", app.url, "--json");
		await vi.waitFor(() => expect(out()).toContain("callbackUrl"));
		process.emit("SIGINT");

		expect(await exit).toBe(0);
		expect(JSON.parse(out().split("\n")[0] ?? "").data.callbackUrl).toBe(
			"https://pay-dev.example.com/payment_intents/callback",
		);
	});

	it("sends no telemetry after Ctrl+C", async () => {
		app = await startDevApp((request, response) => {
			if (request.path.endsWith("/tunnel/status"))
				return json(response, 200, CONNECTED);
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write(": keepalive 1\n\n");
		});
		const sent: CliCommandProperties[] = [];
		const telemetry: CliTelemetry = {
			shouldShowNotice: async () => false,
			markNoticeShown: async () => {},
			send: async (properties) => {
				sent.push(properties);
			},
		};

		const exit = runCli(
			main,
			["listen", "--cwd", project.dir, "--url", app.url, "--json"],
			{ telemetry },
		).catch((error: unknown) => {
			if (error instanceof ExitCalled) return error.code;
			throw error;
		});
		await vi.waitFor(() => expect(out()).toContain("callbackUrl"));
		process.emit("SIGINT");

		expect(await exit).toBe(0);
		expect(sent).toEqual([]);
	});
});
