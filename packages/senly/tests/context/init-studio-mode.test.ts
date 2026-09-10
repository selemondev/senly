/**
 * Studio-mode boot contract: with `SENLY_STUDIO=1`, `init()` boots the context
 * (adapter, queues, endpoints) but must not start BullMQ workers or register
 * repeatable job schedulers — those belong to the host app's process, and a
 * Studio connector session must never duplicate them (spec section D, rule 3).
 */

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import type { Payment } from "@/core/types/payment";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const describeRedis = redisUnavailableReason() ? describe.skip : describe;

/** Minimal adapter factory SenlyOptions.database accepts; reads stay unused. */
const studioAdapterFactory = () => ({
	async create() {
		throw new Error("studio boot test never reads");
	},
	async findOne() {
		throw new Error("studio boot test never reads");
	},
	async findMany() {
		return { rows: [], total: 0 };
	},
	async update() {
		throw new Error("studio boot test never writes");
	},
	async delete() {
		throw new Error("studio boot test never deletes");
	},
	async transaction(fn: () => Promise<void>) {
		await fn();
	},
});

describeRedis("studio-mode boot", () => {
	const savedStudio = process.env.SENLY_STUDIO;
	const savedNodeEnv = process.env.NODE_ENV;

	let redis: TestRedis;
	let client: Redis;
	let senly: Payment<never> | undefined;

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
		process.env.SENLY_STUDIO = "1";
		process.env.NODE_ENV = "development";
		// init() installs a module-level Redis singleton; reset it so this
		// suite owns a clean boot regardless of execution order.
		resetRedis();
	});

	afterEach(async () => {
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
		if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
		else process.env.NODE_ENV = savedNodeEnv;

		// BullMQ Queue instances hold ioredis connections; close them so the
		// suite exits cleanly even when the assertion fails.
		const queues = await senly?.$queues;
		await Promise.allSettled(
			Object.values(queues ?? {}).map((queue) => queue.close()),
		);
		resetRedis();
	});

	it("boots the context without registering schedulers", async () => {
		// SAFETY: the whole options object is cast because the stub adapter
		// implements only the factory call shape a boot touches — a studio
		// boot must never invoke it, and the stub omits unused adapter methods.
		senly = await createSenly({
			appName: "studio-boot-test",
			baseURL: "http://127.0.0.1:0",
			secret: "studio-test-secret",
			database: studioAdapterFactory,
			redis: ioRedisAdapter({
				// SAFETY: bridge ioredis' overloaded method signatures onto the
				// adapter's structural client surface (rate-limit suite does
				// the same); the underlying client is fully compatible.
				client: client as never,
			}),
		} as never);

		const queues = await senly.$queues;
		expect(queues).toBeDefined();

		for (const queue of Object.values(queues ?? {})) {
			const schedulers = await queue.getJobSchedulers();
			expect(schedulers).toHaveLength(0);
		}
	});
});
