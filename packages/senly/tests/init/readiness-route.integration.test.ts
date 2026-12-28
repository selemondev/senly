import { setDefaultTimeout } from "bun:test";

import { daraja } from "@senly/provider/daraja";
import { evm, EVM_PROVIDER_ID } from "@senly/provider/evm";
import { EVM_LOCAL_NETWORK_ID } from "@senly/provider/stablecoins";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { uuidv7 } from "uuidv7";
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
import { closeRunningSenly } from "@/core/runtime/instance";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();
const BASE = "https://billing.acme.co.ke/api/billing";
const WEBHOOK_SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const SECRET_CONSUMER_KEY = "ck_secret_readiness_8812";
const SECRET_CONSUMER_SECRET = "cs_secret_readiness_9923";
const SECRET_PASS_KEY = "pk_secret_readiness_7741";
const SHORT_CODE = "600812";

const SENSITIVE_SUBSTRINGS = [
	WEBHOOK_SECRET,
	SECRET_CONSUMER_KEY,
	SECRET_CONSUMER_SECRET,
	SECRET_PASS_KEY,
	SHORT_CODE,
	"DARAJA_",
	"SENLY_URL",
	"missing_variable",
	"invalid_variable",
	"instance_mode_changed",
	"receiving_account_changed",
	"DARAJA_ENVIRONMENT",
	"staging-invalid-readiness",
	"600999",
	"driver-db-secret-error",
	"driver-redis-secret-error",
] as const;

const assertNoLeaks = (text: string, headers: Headers) => {
	const headerText = [...headers.entries()]
		.map(([name, value]) => `${name}: ${value}`)
		.join("\n");
	for (const forbidden of SENSITIVE_SUBSTRINGS) {
		expect(text).not.toContain(forbidden);
		expect(headerText).not.toContain(forbidden);
	}
};

describe.skipIf(skip !== null)("readiness route (/ready)", () => {
	setDefaultTimeout(60_000);
	let kit: TestDatabase;
	let redis: TestRedis;
	let client: Redis;

	beforeAll(async () => {
		[kit, redis] = await Promise.all([createTestDatabase(), createTestRedis()]);
		client = new Redis({
			host: redis.host,
			port: redis.port,
			lazyConnect: true,
		});
		await client.connect();
	}, 180_000);

	afterAll(async () => {
		client?.disconnect();
		await Promise.allSettled([kit?.teardown(), redis?.teardown()]);
	}, 60_000);

	beforeEach(async () => {
		await kit.reset();
		await kit.pool.query("drop table if exists senly_migration_state");
		vi.stubEnv("SENLY_SECRET", WEBHOOK_SECRET);
		vi.stubEnv("NODE_ENV", "test");
		vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", WEBHOOK_SECRET);
		vi.stubEnv("SENLY_STUDIO", undefined);
		for (const { variables } of describeProviders()) {
			for (const { name } of variables) vi.stubEnv(name, undefined);
		}
	});

	afterEach(async () => {
		await closeRunningSenly();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	const start = (
		providers: SenlyOptions["providers"] = {},
		mode: "live" | "test" = "test",
	) =>
		// SAFETY: ioredis' overloads don't fit the adapter's structural client type.
		createSenly({
			version: "2026-11-26",
			providers,
			mode,
			appName: "readiness-route-test",
			baseURL: "https://billing.acme.co.ke",
			database: kit.stockPool(),
			redis: ioRedisAdapter({ client: client as never }),
			trustSocketAddress: true,
			telemetry: { enabled: false },
		} as never) as Payment<SenlyOptions>;

	const insertAttemptAt = async (createdAt: Date) => {
		const customerId = uuidv7();
		const intentId = uuidv7();
		const attemptId = uuidv7();
		await kit.pool.query(
			`insert into customers (id, first_name, email) values ($1, $2, $3)`,
			[customerId, "Amina", `${customerId}@example.com`],
		);
		await kit.pool.query(
			`insert into payment_intents (id, customer_id, amount, currency) values ($1, $2, $3, $4)`,
			[intentId, customerId, 150_000, "KES"],
		);
		await kit.pool.query(
			`insert into payment_attempts (id, payment_intent_id, provider, network, account, flow, status, amount, currency, asset_id, asset_symbol, asset_decimals, asset_unit, asset_amount, created_at, updated_at)
			 values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15)`,
			[
				attemptId,
				intentId,
				"DARAJA",
				"mpesa",
				SHORT_CODE,
				"PUSH_PROMPT",
				"STARTED",
				150_000,
				"KES",
				"KES",
				"KES",
				2,
				"KES",
				"150000",
				createdAt,
			],
		);
	};

	it("returns 200 when healthy or when an inactive provider had no attempts in the last 7 days", async () => {
		const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
		await insertAttemptAt(eightDaysAgo);

		const senly = start();
		await senly.$context;

		const response = await senly.handler(new Request(`${BASE}/ready`));
		const raw = await response.text();
		expect(response.status).toBe(200);
		expect(JSON.parse(raw)).toEqual({ status: "ready" });
		assertNoLeaks(raw, response.headers);
	});

	it("reports Redis failure without exposing the driver error and recovers", async () => {
		const senly = start();
		const ctx = await senly.$context;
		const probe = () => senly.handler(new Request(`${BASE}/ready`));
		vi.spyOn(ctx.options.redis, "get").mockRejectedValueOnce(
			new Error("driver-redis-secret-error"),
		);
		const response = await probe();
		expect(response.status).toBe(503);
		expect(response.headers.get("cache-control")).toBe("no-store");
		const text = await response.text();
		expect(JSON.parse(text)).toEqual({
			status: "not_ready",
			reasons: ["service_unavailable"],
		});
		assertNoLeaks(text, response.headers);
		expect((await probe()).status).toBe(200);
	});

	it("bounds concurrent probes to one outstanding Redis read, even after timeout", async () => {
		const senly = start();
		const ctx = await senly.$context;
		const pending = Promise.withResolvers<null>();
		const read = vi
			.spyOn(ctx.options.redis, "get")
			.mockReturnValueOnce(pending.promise);
		const probe = () => senly.handler(new Request(`${BASE}/ready`));
		try {
			const started = performance.now();
			const results = await Promise.all(Array.from({ length: 20 }, probe));
			expect(results.every((response) => response.status === 503)).toBe(true);
			expect(
				new Set(results.map((response) => response.headers.get("x-request-id")))
					.size,
			).toBe(20);
			expect((await probe()).status).toBe(503);
			expect(performance.now() - started).toBeLessThan(1500);
			expect(read).toHaveBeenCalledTimes(1);
		} finally {
			pending.resolve(null);
		}
		await vi.waitFor(async () => expect((await probe()).status).toBe(200), {
			timeout: 2000,
		});
	});

	it("withdraws readiness immediately when shutdown starts", async () => {
		const senly = start();
		await senly.$context;
		const closing = senly.close();
		const response = await senly.handler(new Request(`${BASE}/ready`));
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({
			status: "not_ready",
			reasons: ["service_unavailable"],
		});
		await closing;
	});

	it("returns 503 when the schema guard blocks and leaks no detail", async () => {
		await kit.pool.query(
			`create table senly_migration_state (singleton boolean primary key default true, migrating_since timestamp(6) with time zone not null default now(), target varchar(64))`,
		);
		await kit.pool.query(
			`insert into senly_migration_state (singleton, target) values (true, '2026-09-01')`,
		);

		const senly = start();
		const response = await senly.handler(new Request(`${BASE}/ready`));
		const raw = await response.text();

		expect(response.status).toBe(503);
		expect(JSON.parse(raw)).toEqual({
			status: "not_ready",
			reasons: ["migrating"],
		});
		assertNoLeaks(raw, response.headers);
		await kit.pool.query("drop table senly_migration_state");
	});

	it("returns 503 when the mode guard blocks and leaks no variable value, address, or reason detail", async () => {
		await kit.pool.query(
			`insert into payment_instance_state (singleton, mode) values (true, 'test')`,
		);
		vi.stubEnv("NODE_ENV", "production");
		vi.stubEnv("DARAJA_ENVIRONMENT", "production");
		vi.stubEnv("DARAJA_CONSUMER_KEY", SECRET_CONSUMER_KEY);
		vi.stubEnv("DARAJA_CONSUMER_SECRET", SECRET_CONSUMER_SECRET);
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", SHORT_CODE);
		vi.stubEnv("DARAJA_PASS_KEY", SECRET_PASS_KEY);

		const senly = start({ mobile: daraja() }, "live");
		await expect(senly.$context).rejects.toThrow();

		const response = await senly.handler(new Request(`${BASE}/ready`));
		const raw = await response.text();

		expect(response.status).toBe(503);
		expect(JSON.parse(raw)).toEqual({
			status: "not_ready",
			reasons: ["mode_guard"],
		});
		assertNoLeaks(raw, response.headers);
	});

	it("returns 503 when a provider with attempts in the last 7 days is inactive and leaks no secret, address, or reason detail", async () => {
		const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
		await insertAttemptAt(oneHourAgo);

		vi.stubEnv("DARAJA_CONSUMER_KEY", SECRET_CONSUMER_KEY);
		vi.stubEnv("DARAJA_CONSUMER_SECRET", SECRET_CONSUMER_SECRET);
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", SHORT_CODE);
		vi.stubEnv("DARAJA_ENVIRONMENT", "staging-invalid-readiness");

		const senly = start();
		await senly.$context;

		const response = await senly.handler(new Request(`${BASE}/ready`));
		const raw = await response.text();

		expect(response.status).toBe(503);
		expect(JSON.parse(raw)).toEqual({
			status: "not_ready",
			reasons: ["inactive_provider"],
		});
		assertNoLeaks(raw, response.headers);
	});

	it("returns 503 when Daraja restarts with a different shortcode than the stored pin", async () => {
		await kit.pool.query(
			`insert into provider_network_accounts (provider, network, account, accepted_by) values ('DARAJA', 'mpesa', $1, 'ops_admin')`,
			[SHORT_CODE],
		);
		vi.stubEnv("DARAJA_CONSUMER_KEY", SECRET_CONSUMER_KEY);
		vi.stubEnv("DARAJA_CONSUMER_SECRET", SECRET_CONSUMER_SECRET);
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "600999");
		vi.stubEnv("DARAJA_PASS_KEY", SECRET_PASS_KEY);

		const senly = start({ mobile: daraja() });
		await expect(senly.$context).rejects.toThrow();
		const response = await senly.handler(new Request(`${BASE}/ready`));
		const raw = await response.text();
		expect(response.status).toBe(503);
		expect(JSON.parse(raw)).toEqual({
			status: "not_ready",
			reasons: ["account_guard"],
		});
		assertNoLeaks(raw, response.headers);
	});

	it("withdraws readiness when a transfer account changes beside a prompt provider", async () => {
		vi.stubEnv(
			"SENLY_EVM_LOCAL_ADDRESS",
			"0x8ba1f109551bD432803012645Ac136ddd64DBA72",
		);
		vi.stubEnv("SENLY_EVM_LOCAL_RPC_URLS", "http://127.0.0.1:8545");
		vi.stubEnv("DARAJA_CONSUMER_KEY", SECRET_CONSUMER_KEY);
		vi.stubEnv("DARAJA_CONSUMER_SECRET", SECRET_CONSUMER_SECRET);
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", SHORT_CODE);
		vi.stubEnv("DARAJA_PASS_KEY", SECRET_PASS_KEY);
		vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", WEBHOOK_SECRET);
		const senly = start({ evm: evm(), mobile: daraja() });
		const ctx = await senly.$context;
		expect(
			ctx.paymentRegistry.networkAccount(EVM_PROVIDER_ID, EVM_LOCAL_NETWORK_ID),
		).toBeTruthy();
		expect((await senly.handler(new Request(`${BASE}/ready`))).status).toBe(
			200,
		);
		await kit.pool.query(
			"insert into provider_network_accounts (provider,network,account,accepted_by) values ($1,$2,$3,'ops_admin')",
			[
				EVM_PROVIDER_ID,
				EVM_LOCAL_NETWORK_ID,
				"0x1234567890123456789012345678901234567890",
			],
		);
		const drifted = await senly.handler(new Request(`${BASE}/ready`));
		expect(drifted.status).toBe(503);
		expect(await drifted.json()).toEqual({
			status: "not_ready",
			reasons: ["account_guard"],
		});
	});
	it("returns 503 when a live pinned-account drift happens after startup and leaks no address", async () => {
		vi.stubEnv("DARAJA_CONSUMER_KEY", SECRET_CONSUMER_KEY);
		vi.stubEnv("DARAJA_CONSUMER_SECRET", SECRET_CONSUMER_SECRET);
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", SHORT_CODE);
		vi.stubEnv("DARAJA_PASS_KEY", SECRET_PASS_KEY);

		const senly = start({ mobile: daraja() });
		await senly.$context;

		const initial = await senly.handler(new Request(`${BASE}/ready`));
		expect(initial.status).toBe(200);

		await kit.pool.query(
			`insert into provider_network_accounts (provider, network, account, accepted_by) values ('DARAJA', 'mpesa', '600999', 'ops_admin')`,
		);

		const drifted = await senly.handler(new Request(`${BASE}/ready`));
		const raw = await drifted.text();
		expect(drifted.status).toBe(503);
		expect(JSON.parse(raw)).toEqual({
			status: "not_ready",
			reasons: ["account_guard"],
		});
		assertNoLeaks(raw, drifted.headers);
	});

	it("fails closed with 503 database_unavailable when readiness DB reads throw and leaks no error detail", async () => {
		vi.stubEnv("DARAJA_CONSUMER_KEY", SECRET_CONSUMER_KEY);
		vi.stubEnv("DARAJA_CONSUMER_SECRET", SECRET_CONSUMER_SECRET);
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", SHORT_CODE);
		vi.stubEnv("DARAJA_PASS_KEY", SECRET_PASS_KEY);

		const senly = start({ mobile: daraja() });
		const ctx = await senly.$context;
		vi.spyOn(
			ctx.internalAdapter,
			"findPaymentInstanceState",
		).mockRejectedValueOnce(new Error("driver-db-secret-error"));

		const response = await senly.handler(new Request(`${BASE}/ready`));
		const raw = await response.text();
		expect(response.status).toBe(503);
		expect(JSON.parse(raw)).toEqual({
			status: "not_ready",
			reasons: ["database_unavailable"],
		});
		assertNoLeaks(raw, response.headers);
	});
});
