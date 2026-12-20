import { setDefaultTimeout } from "bun:test";

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Queue } from "bullmq";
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
import { defineSenlyPlugin } from "@/core/plugins";
import { closeRunningSenly } from "@/core/runtime/instance";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const describeRedis = redisUnavailableReason() ? describe.skip : describe;

const RUNTIME = Symbol.for("senly.runtime");

const emptyAdapterFactory = () => ({
	async create() {
		throw new Error("rollback test never writes");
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
		throw new Error("rollback test never writes");
	},
	async delete() {
		throw new Error("rollback test never deletes");
	},
	async transaction(fn: () => Promise<void>) {
		await fn();
	},
});

describeRedis(
	"a Senly instance whose startup fails after it registered",
	() => {
		setDefaultTimeout(30_000);
		let redis: TestRedis;
		let client: Redis;

		beforeAll(async () => {
			redis = await createTestRedis();
			client = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await client.connect();
		});

		afterAll(async () => {
			client?.disconnect();
			await redis?.teardown();
		});

		beforeEach(() => {
			vi.stubEnv("NODE_ENV", "test");
			vi.stubEnv(
				"SENLY_SECRET",
				"8f2c1d4e6a7b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d",
			);
			vi.stubEnv("DARAJA_CONSUMER_KEY", "key");
			vi.stubEnv("DARAJA_CONSUMER_SECRET", "secret");
			vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
			vi.stubEnv("DARAJA_PASS_KEY", "pass");
			vi.stubEnv("SENLY_STUDIO", undefined);
		});

		afterEach(async () => {
			vi.restoreAllMocks();
			await closeRunningSenly();
			Reflect.deleteProperty(globalThis, RUNTIME);
			vi.unstubAllEnvs();
		});

		it("closes the queues it opened, rethrows the startup error and leaves no instance registered", async () => {
			const closedQueues: string[] = [];
			const close = Queue.prototype.close;
			vi.spyOn(Queue.prototype, "close").mockImplementation(async function (
				this: Queue,
			) {
				closedQueues.push(this.name);
				return close.call(this);
			});
			const startupError = new Error("plugin init failed");

			// SAFETY: the stub adapter answers reads with empty results, and ioredis' overloads don't fit the adapter's structural client type.
			const senly = createSenly({
				version: "2026-11-26",
				appName: "instance-startup-rollback-test",
				baseURL: "http://127.0.0.1:0",
				database: emptyAdapterFactory,
				redis: ioRedisAdapter({ client: client as never }),
				telemetry: { enabled: false },
				logger: { silent: true },
				plugins: [
					defineSenlyPlugin({
						id: "failing-startup",
						init: () => {
							throw startupError;
						},
					}),
				],
			} as never) as Payment<SenlyOptions>;

			await expect(senly.$context).rejects.toBe(startupError);
			await expect(senly.$queues).rejects.toBe(startupError);

			expect(closedQueues.sort()).toEqual([
				"senly-callback-intake",
				"senly-invoice-process",
				"senly-payment-process",
				"senly-subscription-process",
				"senly-webhook-delivery",
			]);
			// SAFETY: runtime/instance.ts stores a `{ close, warned }` record under this symbol.
			const scope = globalThis as typeof globalThis & {
				[RUNTIME]?: { close: unknown };
			};
			expect(scope[RUNTIME]?.close).toBeUndefined();
		});
	},
);
