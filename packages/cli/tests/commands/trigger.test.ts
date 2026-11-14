import type { ServerResponse } from "node:http";

import { tunnelEventsToken } from "@senly/core/security";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CLI_ERROR_AGENT } from "../../src/core/error-agents";
import { useNpxRunner } from "../npx-runner";
import { runMain } from "../support/cli";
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

let project: TestProject;
let app: DevApp | undefined;
const savedNodeEnv = process.env.NODE_ENV;

beforeEach(async () => {
	project = await makeProject({ basePath: "/api/billing", secret: "s3cret" });
});

afterEach(async () => {
	await app?.close();
	app = undefined;
	await project.cleanup();
	process.env.NODE_ENV = savedNodeEnv;
});

const run = (...args: string[]) =>
	runMain(["trigger", ...args, "--cwd", project.dir]);

const errorDocument = (stderr: string): Record<string, unknown> =>
	JSON.parse(stderr.trim().split("\n").at(-1) ?? "");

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
		if (route === "GET /api/billing/events?limit=1")
			return json(response, 200, { data: [] });
		if (route === "GET /api/billing/events?type=customer.created&limit=1")
			return json(response, 200, {
				data: [{ id: "evt_77", object_type: "customer", object_id: "cus_new" }],
			});
		json(response, 404, { error: { code: "NOT_FOUND", message: route } });
	});

const routes = (target: DevApp): string[] =>
	target.requests.map((request) => `${request.method} ${request.path}`);

describe("trigger", () => {
	it("rejects an unknown event as a usage error", async () => {
		const result = await run("payment.refunded");

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("Can't trigger payment.refunded.");
		expect(result.stderr).toContain("npx @senly/cli trigger payment.cancelled");
	});

	it("rejects an unknown option with at most one suggestion", async () => {
		const result = await run("payment.cancelled", "--phon", "0712345678");

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("Unknown option --phon");
		expect(
			result.stderr.match(/Did you mean/g)?.length ?? 0,
		).toBeLessThanOrEqual(1);
	});

	it("needs --phone to drive a payment to success or failure", async () => {
		app = await paymentsApp({});

		const succeeded = await run("payment.succeeded", "--url", app.url);
		expect(succeeded.code).toBe(2);
		expect(succeeded.stdout).toBe("");
		expect(succeeded.stderr).toContain(
			"npx @senly/cli trigger payment.succeeded --phone 07XXXXXXXX",
		);
		const failed = await run("payment.failed", "--url", app.url);
		expect(failed.code).toBe(2);
		expect(failed.stderr).toContain(
			"npx @senly/cli trigger payment.failed --phone 07XXXXXXXX",
		);
		expect(app.requests).toEqual([]);
	});

	it("reports a missing phone as a missing_phone error in --json", async () => {
		app = await paymentsApp({});

		const result = await run("payment.succeeded", "--url", app.url, "--json");

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		const document = errorDocument(result.stderr);
		expect(document).toMatchObject({
			status: "action_required",
			reason: "missing_phone",
			message: "Can't trigger payment.succeeded. It needs --phone.",
			next: [
				{
					command:
						"npx @senly/cli trigger payment.succeeded --phone 07XXXXXXXX",
				},
			],
			data: {},
		});
		expect(document.agent).toEqual(CLI_ERROR_AGENT.missing_phone);
	});

	it.each(["12345", "0712-345-678"])(
		"rejects the phone number %s, which the API would not accept",
		async (phone) => {
			app = await paymentsApp({});

			const result = await run(
				"payment.succeeded",
				"--url",
				app.url,
				"--phone",
				phone,
			);

			expect(result.code).toBe(2);
			expect(result.stderr).toContain("07XXXXXXXX");
			expect(app.requests).toEqual([]);
		},
	);

	it.each(["production", "staging", "unset"])(
		"refuses with NODE_ENV=%s without calling the app",
		async (nodeEnv) => {
			app = await paymentsApp({});
			if (nodeEnv === "unset") delete process.env.NODE_ENV;
			else process.env.NODE_ENV = nodeEnv;

			const result = await run("payment.cancelled", "--url", app.url);

			expect(result.code).toBe(1);
			expect(result.stdout).toBe("");
			expect(result.stderr).toContain("Can't run trigger. NODE_ENV is");
			expect(result.stderr).toContain(
				"NODE_ENV=development npx @senly/cli trigger payment.cancelled",
			);
			expect(app.requests).toEqual([]);
		},
	);

	it("names production_app in --json when NODE_ENV is production", async () => {
		app = await paymentsApp({});
		process.env.NODE_ENV = "production";

		const result = await run("customer.created", "--url", app.url, "--json");

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(errorDocument(result.stderr)).toMatchObject({
			status: "error",
			reason: "production_app",
		});
	});

	it.each(["payment.cancelled", "customer.created"])(
		"refuses %s without the app's secret, before calling the app",
		async (event) => {
			await project.cleanup();
			project = await makeProject({ basePath: "/api/billing" });
			const savedSecret = process.env.SENLY_WEBHOOK_SECRET;
			delete process.env.SENLY_WEBHOOK_SECRET;
			app = await paymentsApp({});
			try {
				const result = await run(event, "--url", app.url);

				expect(result.code).toBe(2);
				expect(result.stderr).toContain(
					"Can't call the app. trigger needs the app's secret.",
				);
				expect(app.requests).toEqual([]);
			} finally {
				if (savedSecret !== undefined)
					process.env.SENLY_WEBHOOK_SECRET = savedSecret;
			}
		},
	);

	it("refuses an app on another host without --allow-remote", async () => {
		const result = await run(
			"payment.cancelled",
			"--url",
			"http://app.example.com",
		);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain(
			"Can't run trigger against http://app.example.com. It isn't on this machine.",
		);
		expect(result.stderr).toContain("--allow-remote");
	});

	it("refuses when the tunnel isn't connected", async () => {
		app = await startDevApp((_request, response) =>
			json(response, 200, { state: "disabled" }),
		);

		const result = await run("payment.cancelled", "--url", app.url);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("SENLY_TUNNEL_CLOUDFLARE_TOKEN");
		expect(routes(app)).toEqual(["GET /api/billing/tunnel/status"]);
	});

	it("refuses while the tunnel is still connecting", async () => {
		app = await startDevApp((_request, response) =>
			json(response, 200, { state: "connecting" }),
		);

		const result = await run("payment.cancelled", "--url", app.url);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain("It is still connecting");
	});

	it("refuses when it can't read the tunnel status", async () => {
		app = await startDevApp((_request, response) =>
			json(response, 200, { state: "sideways" }),
		);

		const result = await run("payment.cancelled", "--url", app.url, "--json");

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(errorDocument(result.stderr).reason).toBe("tunnel_status_unknown");
		expect(routes(app)).toEqual(["GET /api/billing/tunnel/status"]);
	});

	it("points to listen before it creates the payment, without telling a running listen to start", async () => {
		app = await paymentsApp({ existingCustomer: true });

		const result = await run("payment.cancelled", "--url", app.url);

		expect(result.code).toBe(0);
		const notice =
			"Payment events show in npx @senly/cli listen while it runs in another terminal.";
		const at = result.stderr.indexOf(notice);
		expect(at).toBeGreaterThanOrEqual(0);
		expect(at).toBeLessThan(result.stderr.indexOf("Creating a test payment"));
		expect(result.stderr).not.toMatch(/\bstart\b/i);
		expect(result.stderr.slice(at + notice.length)).not.toContain("listen");
	});

	it("creates the test customer once, then a payment, and cancels it", async () => {
		app = await paymentsApp({});

		const result = await run("payment.cancelled", "--url", app.url);

		expect(result.code).toBe(0);
		expect(result.stdout).toBe("pi_019a\n");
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
		expect(result.stderr).toContain("Created payment pi_019a");
		expect(result.stderr).toContain("Triggered");
	});

	it("reuses the test customer", async () => {
		app = await paymentsApp({ existingCustomer: true });

		const result = await run("payment.cancelled", "--url", app.url);

		expect(result.code).toBe(0);
		expect(routes(app)).not.toContain("POST /api/billing/customers");
		expect(app.requests[2]?.body).toMatchObject({
			customer_id: "cus_existing",
		});
	});

	it("sends the payment prompt to --phone and says to approve it", async () => {
		app = await paymentsApp({ existingCustomer: true });

		const result = await run(
			"payment.succeeded",
			"--url",
			app.url,
			"--phone",
			"0712 345 678",
		);

		expect(result.code).toBe(0);
		expect(result.stdout).toBe("pi_019a\n");
		expect(routes(app).slice(-2)).toEqual([
			"POST /api/billing/payment_intents",
			"POST /api/billing/payment_intents/pi_019a/confirm",
		]);
		expect(app.requests.at(-2)?.body).toMatchObject({
			phone_number: "+254712345678",
		});
		expect(app.requests.at(-1)?.headers["idempotency-key"]).toMatch(/\S+/);
		expect(result.stderr).toContain(
			"Open the payment prompt on +254712345678.",
		);
		expect(result.stderr).toContain("Enter the PIN to approve.");
		expect(result.stderr).not.toMatch(/\byou(r)?\b/i);
		expect(result.stderr).not.toMatch(/m-?pesa|safaricom|daraja|kenya/i);
	});

	it("says to tap Cancel for a failed payment", async () => {
		app = await paymentsApp({ existingCustomer: true });

		const result = await run(
			"payment.failed",
			"--url",
			app.url,
			"--phone",
			"+254712345678",
		);

		expect(result.code).toBe(0);
		expect(result.stderr).toContain("Tap Cancel on the prompt");
		expect(result.stderr).not.toMatch(/m-?pesa|safaricom|daraja|kenya/i);
	});

	it("prints the payment with listen's field names in --json", async () => {
		app = await paymentsApp({ existingCustomer: true });

		const result = await run("payment.cancelled", "--url", app.url, "--json");

		expect(result.code).toBe(0);
		expect(result.stderr).toBe("");
		expect(JSON.parse(result.stdout)).toEqual({
			event: {
				type: "payment.cancelled",
				paymentIntentId: "pi_019a",
				customerId: "cus_existing",
				amount: 100,
				currency: "KES",
				status: "canceled",
			},
			outcome: "accepted",
		});
	});

	it("triggers an API event and prints the event id on stdout", async () => {
		app = await paymentsApp({});

		const result = await run("customer.created", "--url", app.url);

		expect(result.code).toBe(0);
		expect(result.stdout).toBe("evt_77\n");
		expect(result.stderr).toContain("Triggered");
		expect(routes(app)).toEqual([
			"GET /api/billing/events?limit=1",
			"POST /api/billing/customers",
			"GET /api/billing/events?type=customer.created&limit=1",
		]);
	});

	it("prints an API event as one JSON document with --json", async () => {
		app = await paymentsApp({});

		const result = await run("customer.created", "--url", app.url, "--json");

		expect(result.code).toBe(0);
		expect(result.stderr).toBe("");
		expect(JSON.parse(result.stdout)).toEqual({
			event: {
				type: "customer.created",
				id: "evt_77",
				objectType: "customer",
				objectId: "cus_new",
				testClockId: null,
			},
			outcome: "accepted",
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

		const result = await run("payment.cancelled", "--url", app.url);

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("Couldn't create the test payment.");
		expect(result.stderr).toContain("Payment queues are not running");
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

		const result = await run("payment.cancelled", "--url", app.url, "--json");

		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(errorDocument(result.stderr)).toMatchObject({
			status: "error",
			reason: "api_error",
			message: "Couldn't create the test payment.",
			next: [{ command: "npx @senly/cli doctor" }],
			agent,
		});
	});

	it("gives an app error without an agent block the api_error agent block", async () => {
		app = await paymentsApp({
			existingCustomer: true,
			onCreateIntent: (response) =>
				json(response, 503, {
					error: { code: "SERVICE_UNAVAILABLE", message: "Down", agent: "x" },
				}),
		});

		const result = await run("payment.cancelled", "--url", app.url, "--json");

		expect(result.code).toBe(1);
		expect(errorDocument(result.stderr).agent).toEqual(
			CLI_ERROR_AGENT.api_error,
		);
	});
});
