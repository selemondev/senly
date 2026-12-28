import { setDefaultTimeout } from "bun:test";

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
import { closeRunningSenly } from "@/core/runtime/instance";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { NO_CANCEL } from "@/test-support/daraja";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const describeRedis = redisUnavailableReason() ? describe.skip : describe;

const emptyAdapterFactory = () => ({
	async create() {
		throw new Error("registry test never writes");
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
		throw new Error("registry test never writes");
	},
	async delete() {
		throw new Error("registry test never deletes");
	},
	async transaction(fn: () => Promise<void>) {
		await fn();
	},
});

describeRedis("payment provider registry per Senly instance", () => {
	setDefaultTimeout(30_000);
	let redis: TestRedis;
	const clients: Redis[] = [];
	const reversalBodies: Array<{ ResultURL: string }> = [];

	const boot = async (baseURL: string) => {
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
			appName: "registry-test",
			baseURL,
			providers: { daraja: daraja() },
			database: emptyAdapterFactory,
			redis: ioRedisAdapter({ client: client as never }),
			telemetry: { enabled: false },
		} as never) as Payment<SenlyOptions>;
		return senly.$context;
	};

	beforeAll(async () => {
		redis = await createTestRedis();
	});

	afterAll(async () => {
		for (const client of clients) client.disconnect();
		await redis?.teardown();
	});

	beforeEach(() => {
		vi.stubEnv("NODE_ENV", "test");
		vi.stubEnv(
			"SENLY_SECRET",
			"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
		);
		vi.stubEnv("DARAJA_CONSUMER_KEY", "key");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "secret");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
		vi.stubEnv("DARAJA_PASS_KEY", "pass");
		vi.stubEnv(
			"DARAJA_CALLBACK_TOKEN_SECRET",
			"registry-test-only-callback-token",
		);
		vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
		vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
		vi.stubEnv("SENLY_STUDIO", undefined);
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
				const url = String(input);
				if (url.includes("/oauth/")) {
					return Response.json({
						access_token: "token",
						expires_in: "3599",
					});
				}
				reversalBodies.push(JSON.parse(String(init?.body)));
				return Response.json({
					ResponseCode: "0",
					OriginatorConversationID: "oc_1",
					ConversationID: "c_1",
				});
			}),
		);
	});

	afterEach(async () => {
		await closeRunningSenly();
		Reflect.deleteProperty(globalThis, Symbol.for("senly.runtime"));
		reversalBodies.length = 0;
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	const reverse = async (ctx: PaymentContext, transactionId: string) => {
		const configured = ctx.paymentRegistry.configured;
		if (!configured) throw new Error("Missing configured registry");
		const { payments } = configured;
		const quote = {
			sessionId: "purchase",
			money: { amount: 10000, currency: "KES" as const },
		};
		const plan = await payments.prepare({
			...quote,
			optionId: payments.options(quote)[0]!.id,
			reference: "payment",
			idempotencyKey: "payment",
			payer: { phone: "+254712345678" },
		});
		if (plan.kind !== "ready") throw new Error("Could not prepare a payment");
		const prepared = await payments.refund.prepare({
			payment: plan.attempt,
			receipt: {
				reference: "payment",
				providerReference: "checkout",
				channel: "mpesa",
				money: quote.money,
				account: configured.sources[0]!.account,
				occurredAt: new Date(),
				status: "succeeded",
				transactionId,
			},
			reference: "refund-" + transactionId,
			idempotencyKey: "refund-" + transactionId,
			money: quote.money,
		});
		if (prepared.kind !== "ready")
			throw new Error("Could not prepare a reversal");
		expect(
			await payments.refund.send(prepared.attempt, NO_CANCEL.signal),
		).toMatchObject({ kind: "started" });
	};
	it("keeps each instance’s reversal callbacks isolated when one replaces the other", async () => {
		const first = await boot("https://first.test");
		await reverse(first, "QKA1234567");
		const second = await boot("https://second.test");
		expect(first.paymentRegistry).not.toBe(second.paymentRegistry);
		await reverse(second, "QKA7654321");
		expect(
			reversalBodies.map((body) => new URL(body.ResultURL).origin),
		).toEqual(["https://first.test", "https://second.test"]);
		for (const [index, ctx] of [first, second].entries()) {
			const own = ctx.paymentRegistry.configured?.callbacks.find(
				(entry) => entry.name === "reversal",
			);
			expect(own?.url).toBe(reversalBodies[index]!.ResultURL.split("?")[0]);
		}
		await expect(reverse(first, "QKA1234568")).rejects.toThrow("closed");
		expect(reversalBodies).toHaveLength(2);
	});
});
