import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const describeRedis = redisUnavailableReason() ? describe.skip : describe;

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
	let senly: Payment | undefined;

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
		resetRedis();
	});

	afterEach(async () => {
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
		if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
		else process.env.NODE_ENV = savedNodeEnv;

		const queues = await senly?.$queues;
		await Promise.allSettled(
			Object.values(queues ?? {}).map((queue) => queue.close()),
		);
		resetRedis();
	});

	it("boots the context without registering schedulers", async () => {
		// SAFETY: the stub adapter implements only the factory shape, which a studio boot never invokes.
		senly = await createSenly<SenlyOptions>({
			appName: "studio-boot-test",
			baseURL: "http://127.0.0.1:0",
			secret:
				"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
			database: studioAdapterFactory,
			redis: ioRedisAdapter({
				// SAFETY: ioredis' overloaded signatures don't fit the adapter's structural client type, but the client is compatible.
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

	it.each(["staging", undefined])(
		"validates the environment when NODE_ENV is %s",
		async (nodeEnv) => {
			if (nodeEnv === undefined) delete process.env.NODE_ENV;
			else process.env.NODE_ENV = nodeEnv;
			const saved = process.env.DARAJA_CONSUMER_KEY;
			delete process.env.DARAJA_CONSUMER_KEY;
			try {
				expect(() =>
					// SAFETY: the stub adapter implements only the factory shape; validation refuses before it is used.
					createSenly<SenlyOptions>({
						appName: "studio-boot-test",
						baseURL: "https://billing.example.co.ke",
						secret:
							"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
						database: studioAdapterFactory,
						redis: ioRedisAdapter({ client: client as never }),
					} as never),
				).toThrow(/DARAJA_CONSUMER_KEY/);
			} finally {
				if (saved !== undefined) process.env.DARAJA_CONSUMER_KEY = saved;
			}
		},
	);
});
