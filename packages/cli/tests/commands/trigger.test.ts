import { writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";

import { tunnelEventsToken } from "@senly/core/security";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CLI_ERROR_AGENT } from "../../src/core/error-agents";
import { useNpxRunner } from "../npx-runner";
import { fakePrompts, runMain } from "../support/cli";
import {
	CONNECTED,
	type DevApp,
	type JsonValue,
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
const savedSecret = process.env.SENLY_SECRET;

beforeEach(async () => {
	delete process.env.SENLY_SECRET;
	project = await makeProject({ basePath: "/api/billing", secret: "s3cret" });
});

afterEach(async () => {
	await app?.close();
	app = undefined;
	await project.cleanup();
	process.env.NODE_ENV = savedNodeEnv;
	if (savedSecret === undefined) delete process.env.SENLY_SECRET;
	else process.env.SENLY_SECRET = savedSecret;
});

const run = (...args: string[]) =>
	runMain(["trigger", ...args, "--cwd", project.dir]);

const errorDocument = (stderr: string): Record<string, JsonValue> =>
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
	providerReport?: JsonValue;
	onCreateIntent?: (response: ServerResponse) => void;
}): Promise<DevApp> => {
	let intentCurrency = INTENT.currency;
	const listedTypes = new Set<string>();
	const eventsOf = (type: string, event: JsonValue) => {
		const data: JsonValue[] = listedTypes.has(type) ? [event] : [];
		listedTypes.add(type);
		return { data };
	};
	return startDevApp((request: RecordedRequest, response) => {
		const route = `${request.method} ${request.path}`;
		if (route === "GET /api/billing/tunnel/status")
			return json(response, 200, CONNECTED);
		if (route === "GET /api/billing/provider_report") {
			if (opts.providerReport !== undefined) {
				return json(response, 200, opts.providerReport);
			}
			return json(response, 404, {
				error: { code: "NOT_FOUND", message: route },
			});
		}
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
			// SAFETY: mock server receives JSON-parsed payment_intents POST body from trigger.
			const body = request.body as { currency?: string } | undefined;
			intentCurrency = body?.currency ?? INTENT.currency;
			return json(response, 201, {
				...INTENT,
				currency: intentCurrency,
			});
		}
		if (route === "POST /api/billing/payment_intents/pi_019a/cancel")
			return json(response, 200, {
				...INTENT,
				currency: intentCurrency,
				status: "canceled",
			});
		if (route === "POST /api/billing/payment_intents/pi_019a/confirm")
			return json(response, 200, {
				...INTENT,
				currency: intentCurrency,
				status: "processing",
			});
		if (route === "GET /api/billing/events?type=invoice.paid&limit=1")
			return json(response, 200, { data: [] });
		if (route === "GET /api/billing/events?type=customer.created&limit=1")
			return json(
				response,
				200,
				eventsOf("customer.created", {
					id: "evt_77",
					object_type: "customer",
					object_id: "cus_new",
				}),
			);
		if (route === "POST /api/billing/products")
			return json(response, 201, { id: "prod_new" });
		if (route === "POST /api/billing/prices")
			return json(response, 201, { id: "price_new" });
		if (route === "GET /api/billing/events?type=price.created&limit=1")
			return json(
				response,
				200,
				eventsOf("price.created", {
					id: "evt_78",
					object_type: "price",
					object_id: "price_new",
				}),
			);
		json(response, 404, { error: { code: "NOT_FOUND", message: route } });
	});
};

const routes = (target: DevApp): string[] =>
	target.requests.map((request) => `${request.method} ${request.path}`);

describe("trigger", () => {
	it("selects an event and collects a required phone before requesting a payment", async () => {
		app = await paymentsApp({});
		const { prompts, asked } = fakePrompts(["payment.succeeded", "0712345678"]);
		const result = await runMain(
			["trigger", "--cwd", project.dir, "--url", app.url, "--no-color"],
			{ terminal: true, prompts },
		);
		expect(result.code).toBe(0);
		expect(asked.map((item) => item.kind)).toEqual(["autocomplete", "text"]);
		expect(result.stdout).toBe("pi_019a\n");
		expect(result.stderr).toMatch(/Payment status\s+processing/);
		expect(result.stderr).not.toContain("Triggered payment.succeeded");
	});
	it("keeps the event required without a terminal", async () => {
		const result = await run("--json");
		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(errorDocument(result.stderr).message).toContain("event");
	});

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
		expect(
			routes(app).filter(
				(route) => route !== "GET /api/billing/provider_report",
			),
		).toEqual([]);
	});

	it("uses a registered local transfer without asking for a phone when the app has no provider report", async () => {
		app = await paymentsApp({ existingCustomer: true });
		const evm = createRequire(import.meta.url).resolve("@senly/provider/evm");
		await writeFile(
			join(project.dir, "src/billing.ts"),
			`import { evm } from ${JSON.stringify(evm)};
			export const billing = { $schema: {}, options: {
				providers: { evm: evm() }, mode: "test",
			} };`,
		);
		vi.stubEnv(
			"SENLY_EVM_LOCAL_ADDRESS",
			"0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
		);
		vi.stubEnv("SENLY_EVM_LOCAL_RPC_URLS", "http://127.0.0.1:8545");
		try {
			const result = await run("payment.succeeded", "--url", app.url, "--json");
			expect(result.code, result.stderr).toBe(0);
			expect(app.requests.at(-1)?.body).toEqual({
				payment_method: {
					type: "stablecoin",
					network: "eip155:31337",
					asset: "USDC",
				},
			});
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("does not invent a mobile money payment for a project registered for hosted card checkout", async () => {
		app = await paymentsApp({ existingCustomer: true });
		const paystack = createRequire(import.meta.url).resolve(
			"@senly/provider/paystack",
		);
		await writeFile(
			join(project.dir, "src/billing.ts"),
			`import { paystack } from ${JSON.stringify(paystack)};
			export const billing = { $schema: {}, options: {
				providers: { cards: paystack({ channel: "card" }) }, mode: "test",
				baseURL: "https://shop.example.test",
			} };`,
		);
		const result = await run("payment.succeeded", "--url", app.url, "--json");
		expect(result.code).toBe(2);
		expect(errorDocument(result.stderr).message).toContain(
			"No registered payment prompt or transfer",
		);
		expect(app.requests).toEqual([]);
	});

	it("does not require --phone when the app only exposes a PAYER_TRANSFER network with string assets", async () => {
		app = await paymentsApp({
			existingCustomer: true,
			providerReport: {
				mode: "test",
				storedMode: "test",
				currencies: ["USD"],
				providers: [
					{
						key: "evm",
						name: "EVM",
						adapterId: "EVM",
						status: "active",
						packages: [],
						networks: [
							{
								id: "base-sepolia",
								slug: "base-sepolia",
								name: "Base Sepolia",
								mode: "test",
								assets: ["USDC"],
								state: "active",
								ports: ["collect"],
								reasons: [],
								warnings: [],
							},
						],
					},
				],
			},
		});

		const result = await run("payment.succeeded", "--url", app.url, "--json");

		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			event: {
				type: "payment.succeeded",
				currency: "USD",
				network: "base-sepolia",
			},
			outcome: "accepted",
		});
		expect(app.requests.at(-1)?.body).toEqual({
			payment_method: {
				type: "stablecoin",
				network: "base-sepolia",
				asset: "USDC",
			},
		});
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

	it("refuses invoice.paid without --phone before it creates any record", async () => {
		app = await paymentsApp({});

		const result = await run("invoice.paid", "--url", app.url, "--json");

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(errorDocument(result.stderr)).toMatchObject({
			reason: "missing_phone",
			next: [
				{ command: "npx @senly/cli trigger invoice.paid --phone 07XXXXXXXX" },
			],
		});
		expect(routes(app).filter((route) => !route.startsWith("GET "))).toEqual(
			[],
		);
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
			const savedSecret = process.env.SENLY_SECRET;
			delete process.env.SENLY_SECRET;
			app = await paymentsApp({});
			try {
				const result = await run(event, "--url", app.url);

				expect(result.code).toBe(2);
				expect(result.stderr).toContain(
					"Can't call the app. trigger needs the app's secret.",
				);
				expect(app.requests).toEqual([]);
			} finally {
				if (savedSecret !== undefined) process.env.SENLY_SECRET = savedSecret;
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
			"GET /api/billing/provider_report",
			"GET /api/billing/customers?external_id=senly-cli-trigger&limit=1",
			"POST /api/billing/customers",
			"POST /api/billing/payment_intents",
			"POST /api/billing/payment_intents/pi_019a/cancel",
		]);
		const [, , , customer, intent, cancel] = app.requests;
		expect(customer?.body).toMatchObject({ external_id: "senly-cli-trigger" });
		expect(intent?.body).toMatchObject({
			amount: 100,
			currency: "KES",
			customer_id: "cus_new",
		});
		expect(intent?.body).not.toHaveProperty("phone_number");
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

	it("uses the registered prompt flow when the report omits it for a provider alias", async () => {
		app = await paymentsApp({
			providerReport: {
				providers: [
					{
						id: "shop-mobile",
						networks: [
							{
								id: "mpesa",
								state: "active",
								assets: [{ symbol: "mobile", unit: "KES" }],
							},
						],
					},
				],
			},
		});
		const result = await run(
			"payment.succeeded",
			"--phone",
			"+254712345678",
			"--url",
			app.url,
			"--json",
		);
		expect(result.code).toBe(0);
		expect(app.requests.at(-1)?.body).toEqual({
			payment_method: {
				type: "mobile_money",
				network: "mpesa",
				phone: "+254712345678",
			},
		});
	});

	it("uses the first active or simulated option when --currency KES is passed without --network", async () => {
		app = await paymentsApp({
			existingCustomer: true,
			providerReport: {
				providers: [
					{
						id: "DARAJA",
						name: "Daraja",
						networks: [
							{
								id: "mpesa",
								name: "M-Pesa",
								flow: "PUSH_PROMPT",
								state: "active",
								assets: [{ id: "KES", symbol: "KES", unit: "KES" }],
							},
						],
					},
				],
			},
		});

		const result = await run(
			"payment.succeeded",
			"--currency",
			"KES",
			"--phone",
			"+254712345678",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			event: {
				type: "payment.succeeded",
				currency: "KES",
				network: "mpesa",
			},
			outcome: "accepted",
		});
		expect(app.requests.at(-1)?.body).toEqual({
			payment_method: {
				type: "mobile_money",
				network: "mpesa",
				phone: "+254712345678",
			},
		});
	});

	it("falls back to the first simulated option for --currency KES when no active provider report exists", async () => {
		app = await paymentsApp({ existingCustomer: true });

		const result = await run(
			"payment.cancelled",
			"--currency",
			"KES",
			"--url",
			app.url,
			"--json",
		);

		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			event: {
				type: "payment.cancelled",
				currency: "KES",
				network: "mpesa",
			},
			outcome: "accepted",
		});
	});

	it("reuses the test customer", async () => {
		app = await paymentsApp({ existingCustomer: true });

		const result = await run("payment.cancelled", "--url", app.url);

		expect(result.code).toBe(0);
		expect(routes(app)).not.toContain("POST /api/billing/customers");
		expect(app.requests[3]?.body).toMatchObject({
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
				network: "mpesa",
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
			"GET /api/billing/events?type=customer.created&limit=1",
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
