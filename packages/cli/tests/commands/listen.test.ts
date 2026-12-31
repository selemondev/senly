import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { cliWebhookSecret, tunnelEventsToken } from "@senly/core/security";
import type { CliCommandProperties } from "@senly/telemetry";
import { extractKey, verify } from "@senly/webhooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reconnect } from "../../src/commands/listen";
import {
	forwardPoll,
	MISSED_EVENTS_WARNING,
} from "../../src/commands/listen-forward";
import { CLI_ERROR_AGENT } from "../../src/core/error-agents";
import type { CliTelemetry } from "../../src/core/telemetry";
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
const savedSecret = process.env.SENLY_SECRET;
const savedReconnect = { ...reconnect };
const savedPoll = forwardPoll.intervalMs;

beforeEach(async () => {
	delete process.env.SENLY_SECRET;
	project = await makeProject({ basePath: "/api/billing", secret: "s3cret" });
});

afterEach(async () => {
	vi.restoreAllMocks();
	Object.assign(reconnect, savedReconnect);
	forwardPoll.intervalMs = savedPoll;
	vi.unstubAllEnvs();
	await app?.close();
	app = undefined;
	await project.cleanup();
	if (savedSecret === undefined) delete process.env.SENLY_SECRET;
	else process.env.SENLY_SECRET = savedSecret;
});

const registerCallbacks = async (basePath: string, mode: "live" | "test") => {
	const { resolve } = createRequire(import.meta.url);
	await writeFile(
		join(project.dir, "src/billing.ts"),
		`import { paystack } from ${JSON.stringify(resolve("@senly/provider/paystack"))};
		import { daraja } from ${JSON.stringify(resolve("@senly/provider/daraja"))};
		export const billing = { $schema: {}, options: {
			basePath: ${JSON.stringify(basePath)}, mode: ${JSON.stringify(mode)},
			providers: { cards: paystack({ channel: "card" }), mobile: daraja() }
		} };`,
	);
};

const fastReconnect = (): void => {
	reconnect.baseMs = 5;
	reconnect.maxMs = 5;
};

const run = (...args: string[]) =>
	runMain(["listen", "--cwd", project.dir, ...args]);

interface Streaming {
	done: Promise<number>;
	out: () => string;
	err: () => string;
}

const stream = (
	args: string[],
	telemetry: CliTelemetry = silentTelemetry,
	interactive = false,
): Streaming => {
	const stdout: string[] = [];
	const stderr: string[] = [];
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
	const terminal = { isTTY: interactive, columns: 80 };
	const done = (async (): Promise<number> => {
		try {
			await runCli(main, ["listen", "--cwd", project.dir, ...args], {
				telemetry,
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
	return { done, out: () => stdout.join(""), err: () => stderr.join("") };
};

const errorDocument = (stderr: string): Record<string, JsonValue> =>
	JSON.parse(stderr.trim().split("\n").at(-1) ?? "");

const frame = (
	type: string,
	data: { id: string; at: string } & Record<string, JsonValue>,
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

const interrupt = async (running: Streaming): Promise<number> => {
	process.emit("SIGINT");
	return running.done;
};

describe("listen", () => {
	it("names the tunnel keys to set when the plugin reports the tunnel off", async () => {
		app = await startDevApp((_request, response) =>
			json(response, 200, { state: "disabled" }),
		);

		const result = await run("--url", app.url);

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("Can't use the tunnel.");
		for (const key of [
			"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID",
			"SENLY_TUNNEL_CLOUDFLARE_TOKEN",
			"SENLY_TUNNEL_CLOUDFLARE_HOSTNAME",
		])
			expect(result.stderr).toContain(key);
		expect(result.stderr).not.toContain("init --tunnel");
		expect(app.requests.map((request) => request.path)).toEqual([
			"/api/billing/tunnel/status",
		]);
	});

	it("points to init --tunnel when the app has no tunnel route", async () => {
		app = await startDevApp((_request, response) => json(response, 404, {}));

		const result = await run("--url", app.url);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("npx @senly/cli init --tunnel");
	});

	it("prints a failed check once, as the error", async () => {
		app = await startDevApp((_request, response) => json(response, 404, {}));

		const result = await run("--url", app.url);

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr.split("Checking the tunnel").length - 1).toBe(1);
		expect(result.stderr.split("Can't use the tunnel.").length - 1).toBe(1);
	});

	it("explains a tunnel error with the app's message", async () => {
		app = await startDevApp((_request, response) =>
			json(response, 200, { state: "error", message: "token rejected" }),
		);

		const result = await run("--url", app.url);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("token rejected");
	});

	it("tells the user to start the app, then rerun with the same --url, when nothing answers", async () => {
		app = await startDevApp(() => {});
		const { url } = app;
		await app.close();
		app = undefined;

		const result = await run("--url", url);

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain(`Couldn't reach the app at ${url}.`);
		expect(result.stderr).toContain("Start the dev server, then run:");
		expect(result.stderr).toContain(`npx @senly/cli listen --url ${url}`);
	});

	it("says why localhost didn't answer", async () => {
		app = await startDevApp(() => {});
		const port = new URL(app.url).port;
		await app.close();
		app = undefined;

		const result = await run("--url", `http://localhost:${port}`, "--json");

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		const document = errorDocument(result.stderr);
		expect(document.reason).toBe("app_unreachable");
		expect(document.data).toEqual({ url: `http://localhost:${port}` });
	});

	it("asks for a URL when the config has none", async () => {
		const saved = process.env.SENLY_URL;
		delete process.env.SENLY_URL;
		try {
			const result = await run();

			expect(result.code).toBe(2);
			expect(result.stderr).toContain(
				"npx @senly/cli listen --url http://localhost:3000",
			);
		} finally {
			if (saved !== undefined) process.env.SENLY_URL = saved;
		}
	});

	it("needs the instance secret before streaming", async () => {
		await project.cleanup();
		project = await makeProject({ basePath: "/api/billing" });
		app = await streamingApp([]);

		const result = await run("--url", app.url);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("SENLY_SECRET");
		expect(app.requests.map((request) => request.path)).toEqual([
			"/api/billing/tunnel/status",
		]);
	});

	it("ignores WEBHOOK_SECRET, which the app never reads", async () => {
		vi.stubEnv("WEBHOOK_SECRET", "another-service");
		await project.cleanup();
		project = await makeProject({ basePath: "/api/billing" });
		app = await streamingApp([]);

		const result = await run("--url", app.url, "--json");

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(errorDocument(result.stderr)).toMatchObject({
			status: "action_required",
			reason: "missing_secret",
			message: "Can't stream payment events. No instance secret found.",
		});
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

		const result = await run("--url", app.url);

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("The app rejected the instance secret.");
	});

	it("throws the rejected-secret error when a reconnect gets a 401", async () => {
		fastReconnect();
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

		const result = await run("--url", app.url);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("The app rejected the instance secret.");
		expect(result.stderr).not.toContain("Unexpected error");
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

		const running = stream(["--url", app.url, "--json"]);
		await vi.waitFor(() => expect(requested).toBe(true));
		expect(running.out()).not.toContain("listening");
		open();
		await vi.waitFor(() => expect(running.out()).toContain("listening"));

		expect(await interrupt(running)).toBe(130);
	});

	it("carries the agent block on a --json error from the event stream", async () => {
		app = await startDevApp((request, response) => {
			if (request.path === "/api/billing/tunnel/status")
				return json(response, 200, CONNECTED);
			json(response, 500, {
				error: { code: "INTERNAL_ERROR", message: "Database offline." },
			});
		});

		const result = await run("--url", app.url, "--json");

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr.trim().split("\n")).toHaveLength(1);
		const document = errorDocument(result.stderr);
		expect(document.reason).toBe("events_failed");
		expect(document.agent).toEqual(CLI_ERROR_AGENT.events_failed);
	});

	it("rejects an unknown option with at most one suggestion", async () => {
		const result = await run("--forward", "http://localhost:3000");

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("Unknown option --forward");
		expect(
			result.stderr.match(/Did you mean/g)?.length ?? 0,
		).toBeLessThanOrEqual(1);
	});

	it("prints the callback URL and one line per payment stage on stderr, and exits 130 on Ctrl+C", async () => {
		process.env.SENLY_SECRET = "from-env";
		await project.cleanup();
		project = await makeProject({ basePath: "/api/billing" });
		await registerCallbacks("/api/billing", "test");
		app = await streamingApp([...failedSequence, ...succeededSequence]);

		const running = stream(["--url", app.url]);
		await vi.waitFor(() => expect(running.err()).toContain("TJ51ABCDEF"));

		expect(await interrupt(running)).toBe(130);
		expect(running.out()).toBe("");
		const err = running.err();
		expect(err).toMatch(
			/https:\/\/pay-dev\.example\.com\/api\/billing\/scopes\/[^/]+\/providers\/cards\/webhook/,
		);
		const lines = [
			`${clock("2026-10-31T13:20:30.000Z")}  Prompt requested     KES 1.00 to 07••••3813 · payment ${PI_FAILED} · checkout ${CHECKOUT}`,
			`${clock("2026-10-31T13:20:31.000Z")}  Prompt accepted      Provider sent the payment prompt · pi_…5c6d`,
			`${clock("2026-10-31T13:21:00.000Z")}  Verified             Provider has no final result yet · pi_…5c6d`,
			`${clock("2026-10-31T13:21:01.000Z")}  Retry scheduled      Next status check at ${clock("2026-10-31T13:21:31.000Z")} (check 2 of 3) · pi_…5c6d`,
			`${clock("2026-10-31T13:21:31.000Z")}  Verified             Provider reported the payment failed · pi_…5c6d`,
			`${clock("2026-10-31T13:21:32.000Z")}  Payment failed       KES 1.00 · INSUFFICIENT_FUNDS: The M-PESA balance is too low for this payment. Top up the M-PESA account, then pay again. · pi_…5c6d`,
			`${clock("2026-10-31T13:30:00.000Z")}  Prompt requested     KES 1,500.00 to 07••••4521 · payment ${PI_PAID}`,
			`${clock("2026-10-31T13:30:01.000Z")}  Prompt accepted      Provider sent the payment prompt · pi_…3e4f`,
			`${clock("2026-10-31T13:30:13.000Z")}  Callback received    12.3s after the prompt · pi_…3e4f`,
			`${clock("2026-10-31T13:30:14.000Z")}  Verified             Provider confirmed the payment · pi_…3e4f`,
			`${clock("2026-10-31T13:30:15.000Z")}  Payment succeeded    KES 1,500.00 · receipt TJ51ABCDEF · 15.0s · pi_…3e4f`,
		];
		for (const line of lines) expect(err).toContain(line);
		expect(err).not.toMatch(/2547\d{8}|07\d{8}/);
		expect(err).not.toMatch(/\byou(r)?\b/i);
		expect(err).toContain("Canceled. Stopped listening.");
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

		const running = stream(["--url", app.url]);
		await vi.waitFor(() => expect(running.err()).toContain("payment.done"));

		expect(await interrupt(running)).toBe(130);
		for (const line of [
			`${clock("2026-10-31T13:20:15.000Z")}  Tunnel connected     https://dev.acme.com`,
			`${clock("2026-10-31T13:21:00.000Z")}  Tunnel disconnected  Reconnecting in 2s`,
			`${clock("2026-10-31T13:21:05.000Z")}  Prompt rejected      INVALID_PHONE: M-PESA rejected the phone number. · pi_…5c6d`,
			`${clock("2026-10-31T13:21:06.000Z")}  Prompt unconfirmed   PROVIDER_TIMEOUT: M-PESA did not answer the prompt request. Senly checks the payment status in 30 seconds. · pi_…3e4f`,
			`${clock("2026-10-31T13:21:07.000Z")}  Verified             Provider did not answer the status check · pi_…3e4f`,
			`${clock("2026-10-31T13:21:08.000Z")}  Callback received    pi_…3e4f`,
			`${clock("2026-10-31T13:21:09.000Z")}  Payment cancelled    KES 1.00 · CANCELLED_BY_USER · pi_…3e4f`,
			`${clock("2026-10-31T13:21:10.000Z")}  refund.created`,
			"--:--:--  payment.mystery",
		])
			expect(running.err()).toContain(line);
		expect(running.err()).not.toContain("Unexpected error");
	});

	it("prints replayed, queued, refused and expired callbacks and pages that arrived while the app was down", async () => {
		app = await streamingApp([
			frame("tunnel.callback_queued", {
				id: "evt_1",
				at: "2026-11-13T09:15:02.000Z",
				path: "/api/senly/providers/mobile/stk",
			}),
			frame("tunnel.callback_replayed", {
				id: "evt_2",
				at: "2026-11-13T09:16:30.000Z",
				arrivedAt: "2026-11-13T09:15:02.000Z",
				path: "/api/senly/providers/mobile/stk",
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
				path: "/api/senly/providers/mobile/stk",
			}),
			frame("tunnel.callback_dropped", {
				id: "evt_7",
				at: "2026-11-13T09:18:30.000Z",
				path: "/api/senly/providers/mobile/stk",
			}),
			frame("tunnel.page_while_down", {
				id: "evt_5",
				at: "2026-11-13T09:19:00.000Z",
				method: "GET",
				path: "/pay/abc",
			}),
			frame("payment.done", { id: "evt_6", at: "2026-11-13T09:20:00.000Z" }),
		]);

		const running = stream(["--url", app.url]);
		await vi.waitFor(() => expect(running.err()).toContain("payment.done"));

		expect(await interrupt(running)).toBe(130);
		for (const line of [
			`${clock("2026-11-13T09:15:02.000Z")}  Callback queued      /api/senly/providers/mobile/stk · waiting for the app to start`,
			`${clock("2026-11-13T09:16:30.000Z")}  Callback replayed    /api/senly/providers/mobile/stk · first arrived ${clock("2026-11-13T09:15:02.000Z")}`,
			`${clock("2026-11-13T09:17:00.000Z")}  Callback refused     from 203.0.113.5 · /api/senly/providers/daraja/c2b/confirmation · source IP not allowed`,
			`${clock("2026-11-13T09:18:00.000Z")}  Callback expired     /api/senly/providers/mobile/stk · dropped after 7 days in the queue`,
			`${clock("2026-11-13T09:18:30.000Z")}  Callback dropped     /api/senly/providers/mobile/stk · dropped because the queue was full`,
			`${clock("2026-11-13T09:19:00.000Z")}  Page while down      GET /pay/abc · the app was not running`,
		])
			expect(running.err()).toContain(line);
	});

	it("prints one JSON object per line on stdout with --json", async () => {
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

		const running = stream(["--url", app.url, "--json"]);
		await vi.waitFor(() => expect(running.out()).toContain("evt_4"));

		expect(await interrupt(running)).toBe(130);
		const documents = running
			.out()
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(documents).toEqual([
			{
				event: "listening",
				callbacks: [],
			},
			{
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
			{
				event: "payment.retry_scheduled",
				id: "evt_4",
				at: "2026-10-06T09:16:01.000Z",
				paymentIntentId: PI_PAID,
				attempt: 2,
				maxAttempts: 3,
				nextAttemptAt: "2026-10-06T09:16:31.000Z",
			},
		]);
		expect(errorDocument(running.err())).toMatchObject({
			reason: "canceled",
			status: "error",
		});
		expect(
			app.requests.find(
				(request) => request.path === "/api/billing/tunnel/events",
			)?.headers.authorization,
		).toBe(`Bearer ${tunnelEventsToken("s3cret")}`);
	});

	it.each(["ends", "breaks"])(
		"reconnects with the last event id when the app %s the stream",
		async (how) => {
			fastReconnect();
			let streams = 0;
			const accepted = Promise.withResolvers<void>();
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
				response.write(succeededSequence[0] + (succeededSequence[1] ?? ""));
				void accepted.promise.then(() => {
					if (how === "ends") response.end();
					else response.destroy();
				});
			});

			const running = stream(["--url", app.url]);
			await vi.waitFor(() =>
				expect(running.err()).toContain("Prompt accepted"),
			);
			accepted.resolve();
			await vi.waitFor(() => expect(running.err()).toContain("TJ51ABCDEF"));

			expect(await interrupt(running)).toBe(130);
			const [first, second] = eventsRequests(app);
			expect(first?.headers["last-event-id"]).toBeUndefined();
			expect(second?.headers["last-event-id"]).toBe("evt_21");
			expect(second?.headers.authorization).toBe(
				`Bearer ${tunnelEventsToken("s3cret")}`,
			);
			expect(running.err()).toContain("Prompt accepted");
			expect(running.err()).toContain(MISSED_EVENTS_WARNING);
			expect(running.err()).toContain("Reconnected to the app.");
			expect(running.err()).not.toContain("Unexpected error");
		},
	);

	it("prints every event the app sent just before it broke the stream", async () => {
		fastReconnect();
		const sent = [
			{ id: "evt_20", frame: succeededSequence[0] },
			{ id: "evt_21", frame: succeededSequence[1] },
		];
		let streams = 0;
		const broken = Promise.withResolvers<void>();
		app = await startDevApp((request, response) => {
			if (request.path === "/api/billing/tunnel/status")
				return json(response, 200, CONNECTED);
			streams += 1;
			response.writeHead(200, { "content-type": "text/event-stream" });
			if (streams === 1) {
				response.write("id: start\n\n");
				void broken.promise.then(() =>
					response.write(sent.map((event) => event.frame).join(""), () =>
						response.destroy(),
					),
				);
				return;
			}
			const after = request.headers["last-event-id"];
			const replay =
				after === undefined
					? []
					: sent.slice(sent.findIndex((event) => event.id === after) + 1);
			response.write(
				replay.map((event) => event.frame).join("") + succeededSequence[4],
			);
		});

		const running = stream(["--url", app.url]);
		await vi.waitFor(() =>
			expect(running.err()).toContain("Listening for payments"),
		);
		broken.resolve();
		await vi.waitFor(() => expect(running.err()).toContain("TJ51ABCDEF"));

		expect(await interrupt(running)).toBe(130);
		expect(running.err().split("Prompt requested")).toHaveLength(2);
		expect(running.err().split("Prompt accepted")).toHaveLength(2);
	});

	it("keeps reconnecting while each reconnect delivers events", async () => {
		fastReconnect();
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

		const running = stream(["--url", app.url]);
		await vi.waitFor(() => expect(running.err()).toContain("payment.done"));

		expect(await interrupt(running)).toBe(130);
		expect(eventsRequests(app)).toHaveLength(20);
		expect(eventsRequests(app)[19]?.headers["last-event-id"]).toBe("evt_11");
	});

	it("gives up when the stream stays closed for the give-up time", async () => {
		fastReconnect();
		reconnect.giveUpMs = 100;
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

		const result = await run("--url", app.url, "--json");

		expect(result.code).toBe(1);
		expect(
			result.stdout
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line)),
		).toEqual([
			{
				event: "listening",
				callbacks: [],
			},
		]);
		const document = errorDocument(result.stderr);
		expect(document).toMatchObject({
			status: "error",
			reason: "stream_closed",
			message:
				"Lost the connection to the app. The event stream stayed unreachable for 100ms.",
			next: [
				{
					command: `npx @senly/cli listen --url ${app.url}`,
					when: "Start the dev server, then run:",
				},
			],
		});
		expect(document.agent).toEqual(CLI_ERROR_AGENT.stream_closed);
		expect(eventsRequests(app).length).toBeGreaterThan(2);
	});

	it("doubles the wait between reconnects up to the cap and warns once per outage", async () => {
		reconnect.baseMs = 10;
		reconnect.maxMs = 40;
		reconnect.giveUpMs = 400;
		const stamps: number[] = [];
		let streams = 0;
		app = await startDevApp((request, response) => {
			if (request.path === "/api/billing/tunnel/status")
				return json(response, 200, CONNECTED);
			streams += 1;
			stamps.push(Date.now());
			if (streams === 1) {
				response.writeHead(200, { "content-type": "text/event-stream" });
				return response.end();
			}
			json(response, 503, {});
		});

		const result = await run("--url", app.url, "--json");

		expect(result.code).toBe(1);
		const gaps = stamps.slice(1).map((at, index) => at - (stamps[index] ?? 0));
		expect(gaps.length).toBeGreaterThan(5);
		expect(gaps[1]).toBeGreaterThanOrEqual(gaps[0] ?? 0);
		expect(gaps[2]).toBeGreaterThanOrEqual(30);
		expect(Math.max(...gaps.slice(3))).toBeLessThan(80);
		expect(result.stderr.split(MISSED_EVENTS_WARNING)).toHaveLength(2);
	});

	it("needs --timeout in CI", async () => {
		app = await streamingApp([]);

		const result = await runMain(
			["listen", "--cwd", project.dir, "--url", app.url, "--json"],
			{ env: { CI: "1" } },
		);

		expect(result.code).toBe(2);
		expect(errorDocument(result.stderr)).toMatchObject({
			reason: "timeout_required",
			message: "Can't listen in CI without --timeout.",
			next: [{ command: `npx @senly/cli listen --timeout 2m` }],
		});
		expect(app.requests).toEqual([]);
	});

	it("stops by itself with exit 0 when --timeout passes", async () => {
		app = await streamingApp([]);

		const result = await runMain(
			[
				"listen",
				"--cwd",
				project.dir,
				"--url",
				app.url,
				"--timeout",
				"300ms",
				"--json",
			],
			{ env: { CI: "1" } },
		);

		expect(result.code).toBe(0);
		expect(
			result.stdout
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line)),
		).toEqual([
			{
				event: "listening",
				callbacks: [],
			},
			{ event: "stopped", reason: "timeout", timeoutMs: 300 },
		]);
	});

	it("builds the callback URL without a double slash when the base path is /", async () => {
		await registerCallbacks("/", "live");
		app = await startDevApp((request, response) => {
			if (request.path === "/tunnel/status")
				return json(response, 200, CONNECTED);
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write(": keepalive 1\n\n");
		});

		const running = stream(["--url", app.url, "--json"]);
		await vi.waitFor(() => expect(running.out()).toContain("listening"));

		expect(await interrupt(running)).toBe(130);
		const url = "https://pay-dev.example.com/providers/cards/webhook";
		expect(JSON.parse(running.out().split("\n")[0] ?? "")).toEqual({
			event: "listening",
			callbackUrl: url,
			callbacks: [
				{ registration: "cards", name: "webhook", method: "POST", url },
			],
		});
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

		const running = stream(["--url", app.url, "--json"], telemetry);
		await vi.waitFor(() => expect(running.out()).toContain("listening"));

		expect(await interrupt(running)).toBe(130);
		expect(sent).toEqual([]);
	});
});

describe("listen --forward-to", () => {
	interface Target {
		url: string;
		deliveries: {
			headers: Record<string, string | undefined>;
			body: unknown;
			raw: string;
		}[];
		close: () => Promise<void>;
	}

	const startTarget = async (status = 200): Promise<Target> => {
		const deliveries: Target["deliveries"] = [];
		const server = createServer((request, response) => {
			const chunks: Buffer[] = [];
			request.on("data", (chunk: Buffer) => chunks.push(chunk));
			request.on("end", () => {
				const raw = Buffer.concat(chunks).toString("utf8");
				deliveries.push({
					headers: Object.fromEntries(
						Object.entries(request.headers).map(([name, value]) => [
							name,
							Array.isArray(value) ? value.join(",") : value,
						]),
					),
					body: JSON.parse(raw),
					raw,
				});
				response.writeHead(status).end();
			});
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", () => resolve()),
		);
		// SAFETY: a server listening on a TCP port always reports an AddressInfo.
		const { port } = server.address() as AddressInfo;
		return {
			url: `http://127.0.0.1:${port}/webhooks`,
			deliveries,
			close: async () => {
				server.closeAllConnections();
				await new Promise<void>((resolve) => server.close(() => resolve()));
			},
		};
	};

	const SECRET = `whsec_${Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")}`;

	const EVENT = {
		id: "evt_abcdef123456",
		object: "event",
		type: "customer.created",
		data: { id: "cus_1" },
		object_type: "customer",
		object_id: "cus_1",
		api_version: "2026-01-01",
		request_id: null,
		created_at: 1_790_000_000,
	};

	it("rejects a forward target that is not an http or https URL", async () => {
		const result = await run("--forward-to", "ftp://localhost/hook", "--json");

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(errorDocument(result.stderr)).toMatchObject({
			status: "action_required",
			reason: "invalid_url",
			data: { url: "ftp://localhost/hook" },
		});
	});

	it("needs a signing secret", async () => {
		await project.cleanup();
		project = await makeProject({ basePath: "/api/billing" });
		app = await streamingApp([]);

		const result = await run(
			"--forward-to",
			"http://localhost:3000/webhooks",
			"--url",
			app.url,
		);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("No signing secret found.");
		expect(result.stderr).toContain("--secret whsec_...");
		expect(app.requests).toEqual([]);
	});

	it("rejects a signing secret that isn't a whsec_ secret", async () => {
		app = await streamingApp([]);

		const result = await run(
			"--forward-to",
			"http://localhost:3000/webhooks",
			"--url",
			app.url,
			"--secret",
			"not-a-secret",
			"--json",
		);

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(errorDocument(result.stderr)).toMatchObject({
			reason: "invalid_secret",
			message: "Can't sign forwarded events. The signing secret isn't valid.",
		});
		expect(app.requests).toEqual([]);
	});

	it("refuses a --secret that signs with the SENLY_SECRET key", async () => {
		const root =
			"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
		await project.cleanup();
		project = await makeProject({ basePath: "/api/billing", secret: root });
		app = await streamingApp([]);

		const result = await run(
			"--forward-to",
			"http://localhost:3000/webhooks",
			"--url",
			app.url,
			"--secret",
			`whsec_${Buffer.from(extractKey(root)).toString("base64")}`,
			"--json",
		);

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(errorDocument(result.stderr)).toMatchObject({
			reason: "invalid_secret",
			message: "Can't sign forwarded events. The signing secret isn't valid.",
		});
		expect(app.requests).toEqual([]);
	});

	it("delivers the entire first burst in order and picks up a late event after a cut page", async () => {
		forwardPoll.intervalMs = 10;
		fastReconnect();
		const target = await startTarget();
		const events = Array.from({ length: 121 }, (_, index) => ({
			...EVENT,
			id: "evt_" + index,
		}));
		let cut = false;
		let started = false;
		app = await startDevApp((request, response) => {
			if (!started) {
				started = true;
				return json(response, 200, { data: [] });
			}
			const q = new URL(request.path, "http://localhost").searchParams;
			const before = q.get("ending_before");
			const after = q.get("starting_after");
			if (before && !cut) {
				cut = true;
				response.writeHead(200, { "content-length": "1000" });
				response.write('{"data":[');
				setTimeout(() => response.destroy(), 10);
				return;
			}
			const rows =
				target.deliveries.length < events.length - 1
					? events.filter((event) => event.id !== "evt_12")
					: events;
			const limit = Number(q.get("limit"));
			const available = before
				? rows.slice(rows.findIndex((event) => event.id === before) + 1)
				: after
					? rows.slice(
							0,
							rows.findIndex((event) => event.id === after),
						)
					: rows;
			const data = before ? available.slice(0, limit) : available.slice(-limit);
			json(response, 200, {
				data: data.reverse(),
				has_more: available.length > limit,
			});
		});
		const running = stream([
			"--forward-to",
			target.url,
			"--url",
			app.url,
			"--secret",
			SECRET,
		]);
		try {
			await vi.waitFor(
				() => expect(target.deliveries.length).toBeGreaterThanOrEqual(121),
				{ timeout: 5000 },
			);
			expect(target.deliveries.map((d) => d.headers["webhook-id"])).toEqual([
				...events.filter((e) => e.id !== "evt_12").map((e) => e.id),
				"evt_12",
			]);
			expect(running.err()).toContain(MISSED_EVENTS_WARNING);
		} finally {
			await interrupt(running);
			await target.close();
		}
	});

	it("resumes from the same event after the app limits reads", async () => {
		const target = await startTarget();
		let limited = false;
		app = await startDevApp((request, response) => {
			if (request.path.endsWith("limit=1"))
				return json(response, 200, {
					data: [{ ...EVENT, id: "evt_previous" }],
				});
			if (!limited) {
				limited = true;
				response.writeHead(429, { "retry-after": "1" }).end("{}");
				return;
			}
			json(response, 200, {
				data: request.path.includes("ending_before=evt_previous")
					? [EVENT]
					: [],
			});
		});
		const running = stream([
			"--forward-to",
			target.url,
			"--url",
			app.url,
			"--secret",
			SECRET,
		]);
		try {
			await vi.waitFor(() => expect(target.deliveries).toHaveLength(1), {
				timeout: 3000,
			});
			expect(target.deliveries[0]?.body).toMatchObject({ id: EVENT.id });
		} finally {
			await interrupt(running);
			await target.close();
		}
	});

	it("keeps the signing headers and body on the selected target and hides the URL token", async () => {
		const redirected = await startTarget();
		const target = await startDevApp((_request, response) => {
			response.writeHead(307, { location: redirected.url }).end();
		});
		app = await startDevApp((request, response) =>
			json(response, 200, {
				data: request.path.endsWith("limit=1") ? [] : [EVENT],
			}),
		);
		const running = stream([
			"--forward-to",
			target.url + "/hook?token=private-marker",
			"--url",
			app.url,
			"--secret",
			SECRET,
			"--json",
		]);
		try {
			await vi.waitFor(() => expect(running.out()).toContain('"status":307'));
			expect(target.requests[0]?.path).toBe("/hook?token=private-marker");
			expect(redirected.deliveries).toHaveLength(0);
			expect(running.out() + running.err()).not.toContain("private-marker");
			expect(running.out() + running.err()).not.toContain(SECRET);
		} finally {
			await interrupt(running);
			await target.close();
			await redirected.close();
		}
	});

	it("identifies HTTP rejection and shows its time while listening", async () => {
		forwardPoll.intervalMs = 10;
		const target = await startTarget(503);
		app = await startDevApp((request, response) =>
			json(response, 200, {
				data: request.path.endsWith("limit=1") ? [] : [EVENT],
				has_more: false,
			}),
		);
		const running = stream(
			[
				"--forward-to",
				target.url,
				"--url",
				app.url,
				"--secret",
				SECRET,
				"--no-color",
			],
			silentTelemetry,
			true,
		);
		try {
			await vi.waitFor(() => expect(running.err()).toContain("HTTP 503"));
			expect(running.err()).toContain("Connected to");
			expect(running.err()).toContain("Rejected");
			expect(running.err()).toContain(
				new Date(EVENT.created_at * 1000).toTimeString().slice(0, 8),
			);
			expect(running.out()).toBe("");
		} finally {
			await interrupt(running);
			await target.close();
		}
	});

	it("forwards each new event, signed, and exits 130 on Ctrl+C", async () => {
		forwardPoll.intervalMs = 10;
		const target = await startTarget();
		let polls = 0;
		app = await startDevApp((request, response) => {
			if (request.path === "/api/billing/events?limit=1")
				return json(response, 200, { data: [] });
			if (request.path.startsWith("/api/billing/events?limit=100")) {
				polls += 1;
				return json(response, 200, {
					data: polls === 1 ? [EVENT] : [],
					has_more: false,
				});
			}
			json(response, 404, {});
		});

		try {
			const running = stream([
				"--forward-to",
				target.url,
				"--url",
				app.url,
				"--secret",
				SECRET,
			]);
			await vi.waitFor(() => expect(target.deliveries).toHaveLength(1));
			await vi.waitFor(() => expect(running.err()).toContain("200"));

			expect(await interrupt(running)).toBe(130);
			expect(running.out()).toBe("");
			expect(running.err()).toContain(`Forwarding events to ${target.url}.`);
			expect(running.err()).toContain("customer.created");
			expect(running.err()).toContain("Canceled. Stopped forwarding.");
			expect(target.deliveries[0]?.body).toMatchObject({
				id: EVENT.id,
				type: "customer.created",
			});
			expect(target.deliveries[0]?.headers["webhook-signature"]).toBeDefined();
		} finally {
			await target.close();
		}
	});

	it("prints one JSON object per forwarded event on stdout with --json", async () => {
		forwardPoll.intervalMs = 10;
		const target = await startTarget(500);
		let polls = 0;
		app = await startDevApp((request, response) => {
			if (request.path === "/api/billing/events?limit=1")
				return json(response, 200, { data: [] });
			polls += 1;
			json(response, 200, {
				data: polls === 1 ? [EVENT] : [],
				has_more: false,
			});
		});

		try {
			const running = stream([
				"--forward-to",
				target.url,
				"--url",
				app.url,
				"--secret",
				SECRET,
				"--json",
			]);
			await vi.waitFor(() => expect(running.out()).toContain("forwarded"));

			expect(await interrupt(running)).toBe(130);
			const documents = running
				.out()
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line));
			expect(documents[0]).toEqual({
				event: "listening",
				forwardTo: target.url,
			});
			expect(documents[1]).toMatchObject({
				event: "forwarded",
				id: EVENT.id,
				type: "customer.created",
				status: 500,
			});
		} finally {
			await target.close();
		}
	});

	it("signs with a whsec_ secret derived from SENLY_SECRET, prints it, and never signs with SENLY_SECRET", async () => {
		const root =
			"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
		await project.cleanup();
		project = await makeProject({ basePath: "/api/billing", secret: root });
		forwardPoll.intervalMs = 10;
		const target = await startTarget();
		let polls = 0;
		app = await startDevApp((request, response) => {
			if (request.path === "/api/billing/events?limit=1")
				return json(response, 200, { data: [] });
			polls += 1;
			json(response, 200, {
				data: polls === 1 ? [EVENT] : [],
				has_more: false,
			});
		});

		try {
			const running = stream([
				"--forward-to",
				target.url,
				"--url",
				app.url,
				"--json",
			]);
			await vi.waitFor(() => expect(target.deliveries).toHaveLength(1));
			await vi.waitFor(() => expect(running.out()).toContain("forwarded"));

			expect(await interrupt(running)).toBe(130);
			const signing = cliWebhookSecret(root);
			expect(signing).not.toContain(root);
			expect(JSON.parse(running.out().split("\n")[0] ?? "")).toEqual({
				event: "listening",
				forwardTo: target.url,
				secret: signing,
			});
			const [delivery] = target.deliveries;
			await expect(
				verify(delivery!.raw, delivery!.headers, signing),
			).resolves.toBeUndefined();
			await expect(
				verify(delivery!.raw, delivery!.headers, root),
			).rejects.toThrow();
		} finally {
			await target.close();
		}
	});
});
