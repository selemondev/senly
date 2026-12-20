import { setDefaultTimeout } from "bun:test";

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
import {
	DARAJA_PROVIDER_ID,
	requireDarajaAdapter,
} from "@/core/providers/daraja";
import { closeRunningSenly } from "@/core/runtime/instance";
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
		return { rows: [], total: 0 };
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

	it("keeps each instance's own Daraja client when two instances start in one process", async () => {
		const first = await boot("https://first.test");
		const second = await boot("https://second.test");

		expect(first.paymentRegistry).not.toBe(second.paymentRegistry);

		await requireDarajaAdapter(
			first.paymentRegistry.adapter(DARAJA_PROVIDER_ID),
		).directClient.reversalRequest(
			{ transaction_id: "QKA1234567", amount: 10000 },
			NO_CANCEL,
		);
		await requireDarajaAdapter(
			second.paymentRegistry.adapter(DARAJA_PROVIDER_ID),
		).directClient.reversalRequest(
			{ transaction_id: "QKA7654321", amount: 10000 },
			NO_CANCEL,
		);

		expect(reversalBodies.map((body) => body.ResultURL)).toEqual([
			"https://first.test/api/billing/payment_intents/callback",
			"https://second.test/api/billing/payment_intents/callback",
		]);
	});
});
