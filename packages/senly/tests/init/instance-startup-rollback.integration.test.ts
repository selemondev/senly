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
import { DEFAULT_VERSION } from "@/core/utils/version";
import { emptyAdapterFactory } from "@/test-support/empty-adapter";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const describeRedis = redisUnavailableReason() ? describe.skip : describe;

const RUNTIME = Symbol.for("senly.runtime");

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

			const senly = createSenly<SenlyOptions>({
				version: DEFAULT_VERSION,
				appName: "instance-startup-rollback-test",
				baseURL: "http://127.0.0.1:0",
				database: emptyAdapterFactory,
				redis: ioRedisAdapter({ client }),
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
			});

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
