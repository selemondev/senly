import { setDefaultTimeout } from "bun:test";

import { flushRuntimeLogs } from "@senly/logger";
import { getRecentLogs } from "@senly/logger/stream";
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
import { describeProviders } from "@/core/providers/catalog";
import { darajaConsumerCredentials } from "@/core/providers/daraja/apps";
import { getCallbackTokenSecret } from "@/core/providers/daraja/callback-token";
import {
	requireDarajaSettings,
	resolveDarajaEnvironment,
} from "@/core/providers/daraja/settings";
import {
	configuredDarajaShortCode,
	generatePassword,
} from "@/core/providers/daraja/utils";
import { closeRunningSenly } from "@/core/runtime/instance";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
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
		return { rows: [], total: 0 };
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
			baseURL: "http://127.0.0.1:0",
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
		for (const { variables } of describeProviders()) {
			for (const { name } of variables) vi.stubEnv(name, undefined);
		}
	});

	afterEach(async () => {
		await closeRunningSenly();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		for (const client of clients) client.disconnect();
		await redis?.teardown();
	});

	it("starts with only SENLY_SECRET and prints M-PESA inactive at error with the four collect variables", async () => {
		const printed = vi.spyOn(console, "error").mockImplementation(() => {});
		const message =
			"Payment providers: M-PESA inactive (no variables set): missing_variable DARAJA_CONSUMER_KEY | missing_variable DARAJA_CONSUMER_SECRET | missing_variable DARAJA_BUSINESS_SHORT_CODE | missing_variable DARAJA_PASS_KEY; EVM inactive (no variables set); Solana inactive (no variables set); Tron inactive (no variables set).";

		const { lines } = await start();

		expect(lines).toEqual([{ level: "error", message }]);
		expect(
			printed.mock.calls.some(([text]) => String(text).includes(message)),
		).toBe(true);
	});

	it("starts without DARAJA_PASS_KEY and names it as missing_variable", async () => {
		vi.stubEnv("DARAJA_CONSUMER_KEY", "ck_acme_7f3a");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "cs_acme_91bd");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "600123");

		const { lines } = await start();

		expect(lines.map((line) => line.message)).toEqual([
			"Payment providers: M-PESA inactive: missing_variable DARAJA_PASS_KEY.",
		]);
	});

	it("keeps the credentials read at createSenly when process.env changes later", async () => {
		vi.stubEnv("DARAJA_CONSUMER_KEY", "ck_acme_7f3a");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "cs_acme_91bd");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "600123");
		vi.stubEnv("DARAJA_PASS_KEY", "pk_acme_c42e");
		vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", "cbt_acme_5d");
		const printed = vi.spyOn(console, "warn").mockImplementation(() => {});

		const { lines } = await start(() => {
			process.env.DARAJA_CONSUMER_KEY = "ck_changed";
			process.env.DARAJA_PASS_KEY = "pk_changed";
			process.env.DARAJA_BUSINESS_SHORT_CODE = "600999";
			process.env.DARAJA_CALLBACK_TOKEN_SECRET = "cbt_changed";
			process.env.DARAJA_ENVIRONMENT = "production";
		});

		const settings = requireDarajaSettings();
		expect(generatePassword(settings.collect, "20261119120000")).toBe(
			Buffer.from("600123pk_acme_c42e20261119120000").toString("base64"),
		);
		expect(darajaConsumerCredentials(settings, "primary")).toEqual({
			key: "ck_acme_7f3a",
			secret: "cs_acme_91bd",
		});
		expect(getCallbackTokenSecret()).toBe("cbt_acme_5d");
		expect(configuredDarajaShortCode()).toBe("600123");
		expect(resolveDarajaEnvironment()).toBe("sandbox");
		const message =
			"Payment providers: M-PESA active (ports collect; warnings: missing_variable DARAJA_INITIATOR_NAME | missing_variable DARAJA_SECURITY_CREDENTIAL or DARAJA_INITIATOR_PASSWORD).";
		expect(lines).toEqual([{ level: "warn", message }]);
		expect(
			printed.mock.calls.some(([text]) => String(text).includes(message)),
		).toBe(true);
	});
});
