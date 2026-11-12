import type { ServerResponse } from "node:http";

import { tunnelEventsToken } from "@senly/core/security";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { main, runCli } from "../../src/main";
import { useNpxRunner } from "../npx-runner";
import {
	CONNECTED,
	type DevApp,
	json,
	makeProject,
	type RecordedRequest,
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
		await runCli(main, ["trigger", ...args, "--cwd", project.dir]);
	} catch (error) {
		if (error instanceof ExitCalled) return error.code;
		throw error;
	}
	return -1;
};

const out = (): string => stdout.join("");
const err = (): string => stderr.join("");

const INTENT = {
	id: "pi_019a",
	object: "payment_intent",
	amount: 100,
	currency: "KES",
	status: "requires_confirmation",
};

const paymentsApp = (opts: {
	existingCustomer?: boolean;
	onCreateIntent?: (response: ServerResponse) => void;
}): Promise<DevApp> =>
	startDevApp((request: RecordedRequest, response) => {
		const route = `${request.method} ${request.path}`;
		if (route === "GET /api/billing/tunnel/status")
			return json(response, 200, CONNECTED);
		if (
			route ===
			"GET /api/billing/customers?external_id=senly-cli-trigger&limit=1"
		)
			return json(response, 200, {
				object: "list",
				data: opts.existingCustomer ? [{ id: "cus_existing" }] : [],
				has_more: false,
			});
		if (route === "POST /api/billing/customers")
			return json(response, 201, { id: "cus_new" });
		if (route === "POST /api/billing/payment_intents") {
			if (opts.onCreateIntent) return opts.onCreateIntent(response);
			return json(response, 201, INTENT);
		}
		if (route === "POST /api/billing/payment_intents/pi_019a/cancel")
			return json(response, 200, { ...INTENT, status: "canceled" });
		if (route === "POST /api/billing/payment_intents/pi_019a/confirm")
			return json(response, 200, { ...INTENT, status: "processing" });
		json(response, 404, { error: { code: "NOT_FOUND", message: route } });
	});

const routes = (target: DevApp): string[] =>
	target.requests.map((request) => `${request.method} ${request.path}`);

describe("trigger", () => {
	it("rejects an unknown event as a usage error", async () => {
		expect(await run("payment.refunded")).toBe(2);
		expect(err()).toContain("fix: npx @senly/cli trigger payment.cancelled");
	});

	it("needs --phone to drive a payment to success or failure", async () => {
		app = await paymentsApp({});

		expect(await run("payment.succeeded", "--url", app.url)).toBe(2);
		expect(err()).toContain(
			"fix: npx @senly/cli trigger payment.succeeded --phone 07XXXXXXXX",
		);
		expect(await run("payment.failed", "--url", app.url)).toBe(2);
		expect(err()).toContain(
			"fix: npx @senly/cli trigger payment.failed --phone 07XXXXXXXX",
		);
		expect(app.requests).toEqual([]);
	});

	it.each(["12345", "0712-345-678"])(
		"rejects the phone number %s, which the API would not accept",
		async (phone) => {
			app = await paymentsApp({});
			expect(
				await run("payment.succeeded", "--url", app.url, "--phone", phone),
			).toBe(2);
			expect(err()).toContain("07XXXXXXXX");
			expect(app.requests).toEqual([]);
		},
	);

	it.each(["production", "staging", "unset"])(
		"refuses with NODE_ENV=%s without calling the app",
		async (nodeEnv) => {
			app = await paymentsApp({});
			if (nodeEnv === "unset") delete process.env.NODE_ENV;
			else process.env.NODE_ENV = nodeEnv;

			expect(await run("payment.cancelled", "--url", app.url)).toBe(3);
			expect(err()).toContain("trigger only runs in development");
			expect(app.requests).toEqual([]);
		},
	);

	it.each(["payment.cancelled", "customer.created"])(
		"refuses %s without the app's secret, before calling the app",
		async (event) => {
			await project.cleanup();
			project = await makeProject({ basePath: "/api/billing" });
			const savedSecret = process.env.SENLY_WEBHOOK_SECRET;
			delete process.env.SENLY_WEBHOOK_SECRET;
			app = await paymentsApp({});
			try {
				expect(await run(event, "--url", app.url)).toBe(3);
				expect(err()).toContain("trigger needs the app's secret");
				expect(app.requests).toEqual([]);
			} finally {
				if (savedSecret !== undefined)
					process.env.SENLY_WEBHOOK_SECRET = savedSecret;
			}
		},
	);

	it("refuses when the tunnel isn't connected", async () => {
		app = await startDevApp((_request, response) =>
			json(response, 200, { state: "disabled" }),
		);

		expect(await run("payment.cancelled", "--url", app.url)).toBe(3);
		expect(err()).toContain("SENLY_TUNNEL_CLOUDFLARE_TOKEN");
		expect(routes(app)).toEqual(["GET /api/billing/tunnel/status"]);
	});

	it("refuses while the tunnel is still connecting", async () => {
		app = await startDevApp((_request, response) =>
			json(response, 200, { state: "connecting" }),
		);

		expect(await run("payment.cancelled", "--url", app.url)).toBe(3);
		expect(err()).toContain("The tunnel isn't connected yet");
	});

	it("refuses when it can't read the tunnel status", async () => {
		app = await startDevApp((_request, response) =>
			json(response, 200, { state: "sideways" }),
		);

		expect(await run("payment.cancelled", "--url", app.url, "--json")).toBe(3);
		expect(JSON.parse(out()).error.code).toBe("TUNNEL_STATUS_UNKNOWN");
		expect(routes(app)).toEqual(["GET /api/billing/tunnel/status"]);
	});

	it("points to listen before it creates the payment, without telling a running listen to start", async () => {
		let printedBeforePayment = "";
		app = await paymentsApp({
			existingCustomer: true,
			onCreateIntent: (response) => {
				printedBeforePayment = out();
				json(response, 201, INTENT);
			},
		});

		expect(await run("payment.cancelled", "--url", app.url)).toBe(0);
		expect(printedBeforePayment).toContain(
			"Payment events show in npx @senly/cli listen while it runs in another terminal.",
		);
		expect(out()).not.toMatch(/\bstart\b/i);
		expect(out().slice(printedBeforePayment.length)).not.toContain("listen");
	});

	it("creates the test customer once, then a payment, and cancels it", async () => {
		app = await paymentsApp({});

		expect(await run("payment.cancelled", "--url", app.url)).toBe(0);
		expect(routes(app)).toEqual([
			"GET /api/billing/tunnel/status",
			"GET /api/billing/customers?external_id=senly-cli-trigger&limit=1",
			"POST /api/billing/customers",
			"POST /api/billing/payment_intents",
			"POST /api/billing/payment_intents/pi_019a/cancel",
		]);
		const [, , customer, intent, cancel] = app.requests;
		expect(customer?.body).toMatchObject({ external_id: "senly-cli-trigger" });
		expect(intent?.body).toMatchObject({
			amount: 100,
			customer_id: "cus_new",
			phone_number: "+254708374149",
		});
		expect(intent?.headers["idempotency-key"]).toMatch(/\S+/);
		expect(intent?.headers.authorization).toBe(
			`Bearer ${tunnelEventsToken("s3cret")}`,
		);
		expect(cancel?.body).toEqual({
			cancellation_reason: "requested_by_customer",
		});
		expect(out()).toContain("pi_019a");
	});

	it("reuses the test customer", async () => {
		app = await paymentsApp({ existingCustomer: true });

		expect(await run("payment.cancelled", "--url", app.url)).toBe(0);
		expect(routes(app)).not.toContain("POST /api/billing/customers");
		expect(app.requests[2]?.body).toMatchObject({
			customer_id: "cus_existing",
		});
	});

	it("sends the payment prompt to --phone and says to approve it", async () => {
		app = await paymentsApp({ existingCustomer: true });

		expect(
			await run(
				"payment.succeeded",
				"--url",
				app.url,
				"--phone",
				"0712 345 678",
			),
		).toBe(0);
		expect(routes(app).slice(-2)).toEqual([
			"POST /api/billing/payment_intents",
			"POST /api/billing/payment_intents/pi_019a/confirm",
		]);
		expect(app.requests.at(-2)?.body).toMatchObject({
			phone_number: "+254712345678",
		});
		expect(app.requests.at(-1)?.headers["idempotency-key"]).toMatch(/\S+/);
		expect(out()).toContain("Open the payment prompt on +254712345678.");
		expect(out()).toContain("Enter the PIN to approve.");
		expect(out()).toContain("Test payment sent to +254712345678");
		expect(out()).not.toMatch(/\byou(r)?\b/i);
		expect(out()).not.toMatch(/m-?pesa|safaricom|daraja|kenya/i);
	});

	it("says to tap Cancel for a failed payment", async () => {
		app = await paymentsApp({ existingCustomer: true });

		expect(
			await run("payment.failed", "--url", app.url, "--phone", "+254712345678"),
		).toBe(0);
		expect(out()).toContain("Tap Cancel on the prompt");
		expect(out()).not.toMatch(/m-?pesa|safaricom|daraja|kenya/i);
	});

	it("prints the payment with listen's field names in --json", async () => {
		app = await paymentsApp({ existingCustomer: true });

		expect(await run("payment.cancelled", "--url", app.url, "--json")).toBe(0);
		expect(JSON.parse(out())).toEqual({
			ok: true,
			data: {
				event: "payment.cancelled",
				paymentIntentId: "pi_019a",
				customerId: "cus_existing",
				amount: 100,
				currency: "KES",
				status: "canceled",
			},
		});
	});

	it("passes on the app's error message", async () => {
		app = await paymentsApp({
			existingCustomer: true,
			onCreateIntent: (response) =>
				json(response, 503, {
					error: {
						code: "SERVICE_UNAVAILABLE",
						message: "Payment queues are not running",
					},
				}),
		});

		expect(await run("payment.cancelled", "--url", app.url)).toBe(1);
		expect(err()).toContain("Couldn't create the test payment");
		expect(err()).toContain("Payment queues are not running");
	});

	it("passes on the app's agent block in --json", async () => {
		const agent = {
			retry: "after_wait",
			wait_seconds: 30,
			needs_customer: false,
			instruction:
				"Wait 30 seconds, then send the same request again with the same Idempotency-Key.",
		};
		app = await paymentsApp({
			existingCustomer: true,
			onCreateIntent: (response) =>
				json(response, 503, {
					error: {
						code: "SERVICE_UNAVAILABLE",
						message: "Payment queues are not running",
						agent,
					},
				}),
		});

		expect(await run("payment.cancelled", "--url", app.url, "--json")).toBe(1);
		expect(JSON.parse(out())).toEqual({
			ok: false,
			error: {
				code: "API_FAILED",
				message: "Couldn't create the test payment",
				why: "Payment queues are not running",
				fix: "npx @senly/cli doctor",
				agent,
			},
		});
	});

	it("gives an app error without an agent block the API_FAILED agent block", async () => {
		app = await paymentsApp({
			existingCustomer: true,
			onCreateIntent: (response) =>
				json(response, 503, {
					error: { code: "SERVICE_UNAVAILABLE", message: "Down", agent: "x" },
				}),
		});

		expect(await run("payment.cancelled", "--url", app.url, "--json")).toBe(1);
		expect(JSON.parse(out()).error.agent).toEqual({
			retry: "none",
			needs_customer: false,
			instruction:
				"Run the doctor command in fix and correct what it reports, then run the command again.",
		});
	});
});
