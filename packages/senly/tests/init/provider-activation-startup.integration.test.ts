import { setDefaultTimeout } from "bun:test";

import { flushRuntimeLogs } from "@senly/logger";
import { getRecentLogs } from "@senly/logger/stream";
import { createProviderRegistry } from "@senly/provider";
import { daraja } from "@senly/provider/daraja";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { createSenly } from "@/core/init";
import { inspectConfigured } from "@/core/providers/configured";
import { closeRunningSenly } from "@/core/runtime/instance";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const describeRedis = redisUnavailableReason() ? describe.skip : describe;

const emptyAdapterFactory = () => ({
	async create() {
		throw new Error("startup test never writes");
	},
	async findOne() {
		return null;
	},
	async findMany() {
		return [];
	},
	async count() {
		return 0;
	},
	async update() {
		throw new Error("startup test never writes");
	},
	async delete() {
		throw new Error("startup test never deletes");
	},
	async transaction(fn: () => Promise<void>) {
		await fn();
	},
});

describeRedis("provider activation at startup", () => {
	setDefaultTimeout(30_000);
	let redis: TestRedis;
	const clients: Redis[] = [];

	const start = async (afterCreate?: () => void) => {
		const client = new Redis({
			host: redis.host,
			port: redis.port,
			lazyConnect: true,
		});
		await client.connect();
		clients.push(client);
		// SAFETY: the stub adapter answers reads with empty results, and ioredis' overloads don't fit the adapter's structural client type.
		const senly = createSenly({
			version: "2026-11-26",
			appName: "provider-activation-test",
			baseURL: "https://merchant.example",
			providers: { daraja: daraja() },
			database: emptyAdapterFactory,
			redis: ioRedisAdapter({ client: client as never }),
			telemetry: { enabled: false },
		} as never) as Payment<SenlyOptions>;
		afterCreate?.();
		await senly.$context;
		await flushRuntimeLogs();
		const lines = getRecentLogs(
			(event) => event.action === "providers.activation",
		).map((event) => {
			const [entry] = Array.isArray(event.requestLogs) ? event.requestLogs : [];
			const errorMessage =
				event.error instanceof Object && "message" in event.error
					? event.error.message
					: undefined;
			return {
				level: event.level,
				message: String(entry?.message ?? errorMessage),
			};
		});
		return { senly, lines };
	};

	beforeAll(async () => {
		redis = await createTestRedis();
	});

	beforeEach(() => {
		vi.stubEnv(
			"SENLY_SECRET",
			"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
		);
		vi.stubEnv("NODE_ENV", "test");
		for (const { name } of Object.values(daraja().config))
			vi.stubEnv(name, undefined);
		vi.stubEnv("SENLY_STUDIO", undefined);
	});

	afterEach(async () => {
		await closeRunningSenly();
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		for (const client of clients) client.disconnect();
		await redis?.teardown();
	});

	const report = () =>
		inspectConfigured({
			providers: { daraja: daraja() },
			baseURL: "https://merchant.example",
		}).report.providers[0]!;
	it("reports all five missing Daraja variables and refuses to start an explicitly configured provider without credentials", async () => {
		const variables = [
			"DARAJA_CONSUMER_KEY",
			"DARAJA_CONSUMER_SECRET",
			"DARAJA_BUSINESS_SHORT_CODE",
			"DARAJA_PASS_KEY",
			"DARAJA_CALLBACK_TOKEN_SECRET",
		];
		const inspected = report();
		expect(inspected.status).toBe("inactive");
		expect(inspected.networks[0]?.reasons).toEqual(
			variables.map((variable) => ({ type: "missing_variable", variable })),
		);
		await expect(start()).rejects.toThrow(variables.join(", "));
	});
	it("names the missing passkey on inspection and startup without disclosing the other credentials", async () => {
		vi.stubEnv("DARAJA_CONSUMER_KEY", "test-key");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "never-print-this-secret");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "600123");
		vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", "secret-for-tests");
		expect(report().networks[0]?.reasons).toEqual([
			{ type: "missing_variable", variable: "DARAJA_PASS_KEY" },
		]);
		expect(JSON.stringify(report())).not.toContain("never-print-this-secret");
		await expect(start()).rejects.toThrow(
			"Missing provider environment variables: DARAJA_PASS_KEY",
		);
	});
	it("keeps the credentials read at createSenly when process.env changes later", async () => {
		vi.stubEnv("DARAJA_CONSUMER_KEY", "ck_acme_7f3a");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "cs_acme_91bd");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "600123");
		vi.stubEnv("DARAJA_PASS_KEY", "pk_acme_c42e");
		vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", "cbt_acme_5d");
		const requests: {
			url: string;
			body: {
				BusinessShortCode: string;
				Password: string;
				Timestamp: string;
				CallBackURL: string;
			};
		}[] = [];
		const auth: string[] = [];
		vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
			if (init.method === "GET") {
				auth.push(new Headers(init.headers).get("authorization") ?? "");
				return Response.json({ access_token: "mock", expires_in: 3600 });
			}
			requests.push({ url, body: JSON.parse(String(init.body)) });
			return Response.json({
				ResponseCode: "0",
				MerchantRequestID: "merchant",
				CheckoutRequestID: "checkout",
			});
		});

		const { senly, lines } = await start(() => {
			process.env.DARAJA_CONSUMER_KEY = "ck_changed";
			process.env.DARAJA_PASS_KEY = "pk_changed";
			process.env.DARAJA_BUSINESS_SHORT_CODE = "600999";
			process.env.DARAJA_CALLBACK_TOKEN_SECRET = "cbt_changed";
			process.env.DARAJA_ENVIRONMENT = "production";
		});

		const registry = (await senly.$context).paymentRegistry.configured;
		if (!registry) throw new Error("Missing registered provider");
		const quote = {
			sessionId: "purchase",
			money: { amount: 10000, currency: "KES" as const },
		};
		const plan = await registry.payments.prepare({
			...quote,
			optionId: registry.payments.options(quote)[0]!.id,
			reference: "purchase",
			idempotencyKey: "once",
			payer: { phone: "+254712345678" },
		});
		if (plan.type !== "ready") throw new Error("Expected a valid payer");
		expect(
			await registry.payments.collect(
				plan.attempt,
				new AbortController().signal,
			),
		).toMatchObject({ type: "started" });
		expect(auth).toEqual([
			"Basic " + Buffer.from("ck_acme_7f3a:cs_acme_91bd").toString("base64"),
		]);
		expect(requests).toHaveLength(1);
		const { url, body } = requests[0]!;
		expect(new URL(url).hostname).toBe("sandbox.safaricom.co.ke");
		expect(String(body.BusinessShortCode)).toBe("600123");
		expect(body.Password).toBe(
			Buffer.from("600123pk_acme_c42e" + body.Timestamp).toString("base64"),
		);
		const callback = new URL(body.CallBackURL);
		const verifier = await createProviderRegistry({
			providers: {
				daraja: testDarajaProvider({
					...darajaFixtureEnv(),
					DARAJA_BUSINESS_SHORT_CODE: "600123",
					DARAJA_CALLBACK_TOKEN_SECRET: "cbt_acme_5d",
				}),
			},
			baseURL: "https://merchant.example/api/billing",
			mode: "test",
		});
		try {
			const result = await verifier.dispatch(
				{
					path: callback.pathname,
					query: callback.searchParams,
					headers: new Headers(),
					receivedAt: new Date(),
					method: "POST",
					sourceIp: "203.0.113.8",
					body: new TextEncoder().encode(
						JSON.stringify({
							Body: {
								stkCallback: {
									MerchantRequestID: "merchant",
									CheckoutRequestID: "checkout",
									ResultCode: 1032,
									ResultDesc: "Cancelled",
								},
							},
						}),
					),
				},
				new AbortController().signal,
			);
			expect(result.type).toBe("event");
		} finally {
			await verifier.shutdown();
		}

		expect(lines).toContainEqual({
			level: "info",
			message: "Payment providers: M-PESA active (ports collect).",
		});
	});
});
