import { tunnelEventsToken } from "@senly/core/security";
import type { CliCommandProperties } from "@senly/telemetry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reconnect } from "../../src/commands/listen";
import { CLI_ERROR_AGENT } from "../../src/core/error-agents";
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
const savedDelay = reconnect.delayMs;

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
	reconnect.delayMs = savedDelay;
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
	data: { id: string; at: string } & Record<string, unknown>,
): string =>
	`id: ${data.id}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

const clock = (at: string): string => new Date(at).toTimeString().slice(0, 8);

const eventsRequests = (dev: DevApp) =>
	dev.requests.filter((request) => request.path.endsWith("/tunnel/events"));

const PI_FAILED = "pi_0d3c9a1b2e4f5c6d";
const PI_PAID = "pi_7e8f9a0b1c2d3e4f";
const CHECKOUT = "cs_5a6b7c8d9e0f1a2b";

const failedSequence = [
	frame("payment.prompt_requested", {
		id: "evt_10",
		at: "2026-10-31T13:20:30.000Z",
		paymentIntentId: PI_FAILED,
		amount: 100,
		currency: "KES",
		phone: "07••••3813",
		checkoutSessionId: CHECKOUT,
	}),
	frame("payment.prompt_accepted", {
		id: "evt_11",
		at: "2026-10-31T13:20:31.000Z",
		paymentIntentId: PI_FAILED,
	}),
	frame("payment.verified", {
		id: "evt_12",
		at: "2026-10-31T13:21:00.000Z",
		paymentIntentId: PI_FAILED,
		outcome: "pending",
	}),
	frame("payment.retry_scheduled", {
		id: "evt_13",
		at: "2026-10-31T13:21:01.000Z",
		paymentIntentId: PI_FAILED,
		attempt: 2,
		maxAttempts: 3,
		nextAttemptAt: "2026-10-31T13:21:31.000Z",
	}),
	frame("payment.verified", {
		id: "evt_14",
		at: "2026-10-31T13:21:31.000Z",
		paymentIntentId: PI_FAILED,
		outcome: "failed",
	}),
	frame("payment.failed", {
		id: "evt_15",
		at: "2026-10-31T13:21:32.000Z",
		paymentIntentId: PI_FAILED,
		amount: 100,
		currency: "KES",
		checkoutSessionId: CHECKOUT,
		latencyMs: 62000,
		error: {
			code: "INSUFFICIENT_FUNDS",
			message: "The M-PESA balance is too low for this payment.",
			action: "Top up the M-PESA account, then pay again.",
		},
	}),
];

const succeededSequence = [
	frame("payment.prompt_requested", {
		id: "evt_20",
		at: "2026-10-31T13:30:00.000Z",
		paymentIntentId: PI_PAID,
		amount: 150000,
		currency: "KES",
		phone: "07••••4521",
	}),
	frame("payment.prompt_accepted", {
		id: "evt_21",
		at: "2026-10-31T13:30:01.000Z",
		paymentIntentId: PI_PAID,
	}),
	frame("payment.callback_received", {
		id: "evt_22",
		at: "2026-10-31T13:30:13.000Z",
		paymentIntentId: PI_PAID,
		latencyMs: 12300,
	}),
	frame("payment.verified", {
		id: "evt_23",
		at: "2026-10-31T13:30:14.000Z",
		paymentIntentId: PI_PAID,
		outcome: "succeeded",
	}),
	frame("payment.succeeded", {
		id: "evt_24",
		at: "2026-10-31T13:30:15.000Z",
		paymentIntentId: PI_PAID,
		amount: 150000,
		currency: "KES",
		reference: "TJ51ABCDEF",
		latencyMs: 15000,
	}),
];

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
		expect(err()).toContain(`Couldn't reach the app at ${url}`);
		expect(err()).toContain(
			`fix: start the dev server, then run npx @senly/cli listen --url ${url}`,
		);
	});

	it("says why localhost didn't answer", async () => {
		app = await startDevApp(() => {});
		const port = new URL(app.url).port;
		await app.close();
		app = undefined;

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
		expect(err()).toContain("The app rejected the instance secret");
	});

	it("throws the rejected-secret error when a reconnect gets a 401", async () => {
		reconnect.delayMs = 5;
		let streams = 0;
		app = await startDevApp((request, response) => {
			if (request.path === "/api/billing/tunnel/status")
				return json(response, 200, CONNECTED);
			streams += 1;
			if (streams === 1) {
				response.writeHead(200, { "content-type": "text/event-stream" });
				return response.end(": keepalive 1\n\n");
			}
			json(response, 401, {});
		});

		expect(await run("--url", app.url)).toBe(1);
		expect(err()).toContain("The app rejected the instance secret");
		expect(err()).not.toContain("UNEXPECTED");
	});

	it("prints the listening line only once the event stream is open", async () => {
		let open = (): void => {};
		let requested = false;
		app = await startDevApp((request, response) => {
			if (request.path === "/api/billing/tunnel/status")
				return json(response, 200, CONNECTED);
			requested = true;
			open = () => {
				response.writeHead(200, { "content-type": "text/event-stream" });
				response.write(": keepalive 1\n\n");
			};
		});

		const exit = run("--url", app.url, "--json");
		await vi.waitFor(() => expect(requested).toBe(true));
		expect(out()).not.toContain("listening");
		open();
		await vi.waitFor(() => expect(out()).toContain("listening"));
		process.emit("SIGINT");

		expect(await exit).toBe(0);
	});

	it("carries the agent block on a --json error from the event stream", async () => {
		app = await startDevApp((request, response) => {
			if (request.path === "/api/billing/tunnel/status")
				return json(response, 200, CONNECTED);
			json(response, 500, {
				error: { code: "INTERNAL_ERROR", message: "Database offline." },
			});
		});

		expect(await run("--url", app.url, "--json")).toBe(1);
		const documents = out()
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(documents).toHaveLength(1);
		const [{ error }] = documents;
		expect(error.code).toBe("EVENTS_FAILED");
		expect(error.agent).toEqual(CLI_ERROR_AGENT.EVENTS_FAILED);
	});

	it("prints the callback URL, one line per payment stage, and stops on Ctrl+C", async () => {
		process.env.SENLY_WEBHOOK_SECRET = "from-env";
		await project.cleanup();
		project = await makeProject({ basePath: "/api/billing" });
		app = await streamingApp([...failedSequence, ...succeededSequence]);

		const exit = run("--url", app.url);
		await vi.waitFor(() => expect(out()).toContain("TJ51ABCDEF"));
		process.emit("SIGINT");

		expect(await exit).toBe(0);
		expect(out()).toContain(
			"https://pay-dev.example.com/api/billing/payment_intents/callback",
		);
		const lines = [
			`${clock("2026-10-31T13:20:30.000Z")}  Prompt requested     KES 1.00 to 07••••3813 · payment ${PI_FAILED} · checkout ${CHECKOUT}`,
			`${clock("2026-10-31T13:20:31.000Z")}  Prompt accepted      M-PESA sent the prompt to the phone · pi_…5c6d`,
			`${clock("2026-10-31T13:21:00.000Z")}  Verified             M-PESA has no final result yet · pi_…5c6d`,
			`${clock("2026-10-31T13:21:01.000Z")}  Retry scheduled      Next status check at ${clock("2026-10-31T13:21:31.000Z")} (check 2 of 3) · pi_…5c6d`,
			`${clock("2026-10-31T13:21:31.000Z")}  Verified             M-PESA reports the payment failed · pi_…5c6d`,
			`${clock("2026-10-31T13:21:32.000Z")}  Payment failed       KES 1.00 · INSUFFICIENT_FUNDS: The M-PESA balance is too low for this payment. Top up the M-PESA account, then pay again. · pi_…5c6d`,
			`${clock("2026-10-31T13:30:00.000Z")}  Prompt requested     KES 1,500.00 to 07••••4521 · payment ${PI_PAID}`,
			`${clock("2026-10-31T13:30:01.000Z")}  Prompt accepted      M-PESA sent the prompt to the phone · pi_…3e4f`,
			`${clock("2026-10-31T13:30:13.000Z")}  Callback received    12.3s after the prompt · pi_…3e4f`,
			`${clock("2026-10-31T13:30:14.000Z")}  Verified             M-PESA confirms the payment · pi_…3e4f`,
			`${clock("2026-10-31T13:30:15.000Z")}  Payment succeeded    KES 1,500.00 · receipt TJ51ABCDEF · 15.0s · pi_…3e4f`,
		];
		for (const line of lines) expect(out()).toContain(line);
		expect(out()).not.toMatch(/2547\d{8}|07\d{8}/);
		expect(out()).not.toMatch(/\byou(r)?\b/i);
		expect(out()).toContain("Stopped listening");
		const events = eventsRequests(app)[0];
		expect(events?.headers.authorization).toBe(
			`Bearer ${tunnelEventsToken("from-env")}`,
		);
		expect(events?.headers.accept).toBe("text/event-stream");
		expect(events?.headers["last-event-id"]).toBeUndefined();
	});

	it("prints tunnel changes, prompt errors, cancellations and unknown events", async () => {
		app = await streamingApp([
			`event: tunnel.connected\ndata: ${JSON.stringify({ id: "evt_0", at: "2026-10-31T13:20:15.000Z", url: "https://dev.acme.com" })}\n\n`,
			frame("tunnel.disconnected", {
				id: "evt_1",
				at: "2026-10-31T13:21:00.000Z",
				retryInMs: 2000,
			}),
			frame("payment.prompt_rejected", {
				id: "evt_2",
				at: "2026-10-31T13:21:05.000Z",
				paymentIntentId: PI_FAILED,
				error: {
					code: "INVALID_PHONE",
					message: "M-PESA rejected the phone number.",
				},
			}),
			frame("payment.prompt_unconfirmed", {
				id: "evt_3",
				at: "2026-10-31T13:21:06.000Z",
				paymentIntentId: PI_PAID,
				error: {
					code: "PROVIDER_TIMEOUT",
					message: "M-PESA did not answer the prompt request.",
					action: "Senly checks the payment status in 30 seconds.",
				},
			}),
			frame("payment.verified", {
				id: "evt_4",
				at: "2026-10-31T13:21:07.000Z",
				paymentIntentId: PI_PAID,
				outcome: "unavailable",
			}),
			frame("payment.callback_received", {
				id: "evt_5",
				at: "2026-10-31T13:21:08.000Z",
				paymentIntentId: PI_PAID,
			}),
			frame("payment.cancelled", {
				id: "evt_6",
				at: "2026-10-31T13:21:09.000Z",
				paymentIntentId: PI_PAID,
				amount: 100,
				currency: "KES",
				error: { code: "CANCELLED_BY_USER" },
			}),
			frame("refund.created", { id: "evt_7", at: "2026-10-31T13:21:10.000Z" }),
			"id: evt_8\nevent: payment.mystery\ndata: not json\n\n",
			frame("payment.done", { id: "evt_9", at: "2026-10-31T13:21:11.000Z" }),
		]);

		const exit = run("--url", app.url);
		await vi.waitFor(() => expect(out()).toContain("payment.done"));
		process.emit("SIGINT");

		expect(await exit).toBe(0);
		for (const line of [
			`${clock("2026-10-31T13:20:15.000Z")}  Tunnel connected     https://dev.acme.com`,
			`${clock("2026-10-31T13:21:00.000Z")}  Tunnel disconnected  Reconnecting in 2s`,
			`${clock("2026-10-31T13:21:05.000Z")}  Prompt rejected      INVALID_PHONE: M-PESA rejected the phone number. · pi_…5c6d`,
			`${clock("2026-10-31T13:21:06.000Z")}  Prompt unconfirmed   PROVIDER_TIMEOUT: M-PESA did not answer the prompt request. Senly checks the payment status in 30 seconds. · pi_…3e4f`,
			`${clock("2026-10-31T13:21:07.000Z")}  Verified             M-PESA did not answer the status query · pi_…3e4f`,
			`${clock("2026-10-31T13:21:08.000Z")}  Callback received    pi_…3e4f`,
			`${clock("2026-10-31T13:21:09.000Z")}  Payment cancelled    KES 1.00 · CANCELLED_BY_USER · pi_…3e4f`,
			`${clock("2026-10-31T13:21:10.000Z")}  refund.created`,
			"--:--:--  payment.mystery",
		])
			expect(out()).toContain(line);
		expect(err()).not.toContain("UNEXPECTED");
	});

	it("prints replayed, queued, refused and expired callbacks and pages that arrived while the app was down", async () => {
		app = await streamingApp([
			frame("tunnel.callback_queued", {
				id: "evt_1",
				at: "2026-11-13T09:15:02.000Z",
				path: "/api/senly/payment_intents/callback",
			}),
			frame("tunnel.callback_replayed", {
				id: "evt_2",
				at: "2026-11-13T09:16:30.000Z",
				arrivedAt: "2026-11-13T09:15:02.000Z",
				path: "/api/senly/payment_intents/callback",
			}),
			frame("tunnel.callback_refused", {
				id: "evt_3",
				at: "2026-11-13T09:17:00.000Z",
				ip: "203.0.113.5",
				path: "/api/senly/providers/daraja/c2b/confirmation",
			}),
			frame("tunnel.callback_expired", {
				id: "evt_4",
				at: "2026-11-13T09:18:00.000Z",
				path: "/api/senly/payment_intents/callback",
			}),
			frame("tunnel.callback_dropped", {
				id: "evt_7",
				at: "2026-11-13T09:18:30.000Z",
				path: "/api/senly/payment_intents/callback",
			}),
			frame("tunnel.page_while_down", {
				id: "evt_5",
				at: "2026-11-13T09:19:00.000Z",
				method: "GET",
				path: "/pay/abc",
			}),
			frame("payment.done", { id: "evt_6", at: "2026-11-13T09:20:00.000Z" }),
		]);

		const exit = run("--url", app.url);
		await vi.waitFor(() => expect(out()).toContain("payment.done"));
		process.emit("SIGINT");

		expect(await exit).toBe(0);
		for (const line of [
			`${clock("2026-11-13T09:15:02.000Z")}  Callback queued      /api/senly/payment_intents/callback · waiting for the app to start`,
			`${clock("2026-11-13T09:16:30.000Z")}  Callback replayed    /api/senly/payment_intents/callback · first arrived ${clock("2026-11-13T09:15:02.000Z")}`,
			`${clock("2026-11-13T09:17:00.000Z")}  Callback refused     from 203.0.113.5 · /api/senly/providers/daraja/c2b/confirmation · not a Safaricom IP`,
			`${clock("2026-11-13T09:18:00.000Z")}  Callback expired     /api/senly/payment_intents/callback · dropped after 7 days in the queue`,
			`${clock("2026-11-13T09:18:30.000Z")}  Callback dropped     /api/senly/payment_intents/callback · dropped because the queue was full`,
			`${clock("2026-11-13T09:19:00.000Z")}  Page while down      GET /pay/abc · the app was not running`,
		])
			expect(out()).toContain(line);
	});
	it("prints one JSON document per event with --json", async () => {
		app = await streamingApp([
			frame("payment.cancelled", {
				id: "evt_3",
				at: "2026-10-06T09:16:00.000Z",
				paymentIntentId: PI_PAID,
				amount: 100,
				currency: "KES",
				latencyMs: 4000,
				error: {
					code: "CANCELLED_BY_USER",
					message: "The prompt was cancelled.",
				},
			}),
			frame("payment.retry_scheduled", {
				id: "evt_4",
				at: "2026-10-06T09:16:01.000Z",
				paymentIntentId: PI_PAID,
				attempt: 2,
				maxAttempts: 3,
				nextAttemptAt: "2026-10-06T09:16:31.000Z",
			}),
		]);

		const exit = run("--url", app.url, "--json");
		await vi.waitFor(() => expect(out()).toContain("evt_4"));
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
					paymentIntentId: PI_PAID,
					amount: 100,
					currency: "KES",
					latencyMs: 4000,
					error: {
						code: "CANCELLED_BY_USER",
						message: "The prompt was cancelled.",
					},
				},
			},
			{
				ok: true,
				data: {
					event: "payment.retry_scheduled",
					id: "evt_4",
					at: "2026-10-06T09:16:01.000Z",
					paymentIntentId: PI_PAID,
					attempt: 2,
					maxAttempts: 3,
					nextAttemptAt: "2026-10-06T09:16:31.000Z",
				},
			},
		]);
		expect(
			app.requests.find(
				(request) => request.path === "/api/billing/tunnel/events",
			)?.headers.authorization,
		).toBe(`Bearer ${tunnelEventsToken("s3cret")}`);
	});

	it.each(["ends", "breaks"])(
		"reconnects with the last event id when the app %s the stream",
		async (how) => {
			reconnect.delayMs = 5;
			let streams = 0;
			app = await startDevApp((request, response) => {
				if (request.path === "/api/billing/tunnel/status")
					return json(response, 200, CONNECTED);
				streams += 1;
				response.writeHead(200, { "content-type": "text/event-stream" });
				if (streams > 1) {
					response.write(
						frame("payment.succeeded", {
							id: "evt_3",
							at: "2026-10-31T13:30:15.000Z",
							paymentIntentId: PI_PAID,
							amount: 100,
							currency: "KES",
							reference: "TJ51ABCDEF",
						}),
					);
					return;
				}
				response.write(
					succeededSequence[0] + (succeededSequence[1] ?? ""),
					() => {
						if (how === "ends") response.end();
						else response.destroy();
					},
				);
			});

			const exit = run("--url", app.url);
			await vi.waitFor(() => expect(out()).toContain("TJ51ABCDEF"));
			process.emit("SIGINT");

			expect(await exit).toBe(0);
			const [first, second] = eventsRequests(app);
			expect(first?.headers["last-event-id"]).toBeUndefined();
			expect(second?.headers["last-event-id"]).toBe("evt_21");
			expect(second?.headers.authorization).toBe(
				`Bearer ${tunnelEventsToken("s3cret")}`,
			);
			expect(out()).toContain("Prompt accepted");
			expect(err()).toContain("Connection to the app dropped. Reconnecting.");
			expect(out()).toContain("Reconnected to the app.");
			expect(err()).not.toContain("UNEXPECTED");
		},
	);

	it("keeps reconnecting while each reconnect delivers events", async () => {
		reconnect.delayMs = 5;
		let count = 0;
		app = await startDevApp((request, response) => {
			if (request.path === "/api/billing/tunnel/status")
				return json(response, 200, CONNECTED);
			count += 1;
			if (count === 20) {
				response.writeHead(200, { "content-type": "text/event-stream" });
				return response.write(
					frame("payment.done", {
						id: "evt_9",
						at: "2026-10-31T13:21:11.000Z",
					}),
				);
			}
			if (count % 10 === 1) {
				response.writeHead(200, { "content-type": "text/event-stream" });
				return response.end(
					frame("refund.created", {
						id: `evt_${count}`,
						at: "2026-10-31T13:21:10.000Z",
					}),
				);
			}
			json(response, 503, {});
		});

		const exit = run("--url", app.url);
		await vi.waitFor(() => expect(out()).toContain("payment.done"));
		process.emit("SIGINT");

		expect(await exit).toBe(0);
		expect(eventsRequests(app)).toHaveLength(20);
		expect(eventsRequests(app)[19]?.headers["last-event-id"]).toBe("evt_11");
	});

	it("gives up after ten failed reconnects", async () => {
		reconnect.delayMs = 5;
		let streams = 0;
		app = await startDevApp((request, response) => {
			if (request.path === "/api/billing/tunnel/status")
				return json(response, 200, CONNECTED);
			streams += 1;
			if (streams === 1) {
				response.writeHead(200, { "content-type": "text/event-stream" });
				return response.end();
			}
			json(response, 503, {});
		});

		expect(await run("--url", app.url, "--json")).toBe(1);
		const { error } = JSON.parse(out().trim().split("\n").at(-1) ?? "");
		expect(error.code).toBe("STREAM_CLOSED");
		expect(error.agent).toEqual(CLI_ERROR_AGENT.STREAM_CLOSED);
		expect(error.message).toBe("Lost the connection to the app");
		expect(error.fix).toBe(
			`start the dev server, then run npx @senly/cli listen --url ${app.url}`,
		);
		expect(eventsRequests(app)).toHaveLength(11);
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
