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
} from "vitest";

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

const unusedAdapterFactory = () => ({
	async create() {
		throw new Error("queue boot test never writes");
	},
	async findOne() {
		throw new Error("queue boot test never reads");
	},
	async findMany() {
		return { rows: [], total: 0 };
	},
	async update() {
		throw new Error("queue boot test never writes");
	},
	async delete() {
		throw new Error("queue boot test never deletes");
	},
	async transaction(fn: () => Promise<void>) {
		await fn();
	},
});

const recordingEmailAdapter = {
	async send() {
		return { provider: "test", accepted: [] };
	},
};

describeRedis("queue setup from createSenly options", () => {
	const savedStudio = process.env.SENLY_STUDIO;
	const savedNodeEnv = process.env.NODE_ENV;
	const savedSecret = process.env.SENLY_WEBHOOK_SECRET;

	let redis: TestRedis;
	let client: Redis;
	let senly: Payment | undefined;

	const boot = async (options: Pick<SenlyOptions, "email" | "queues">) => {
		// SAFETY: the stub adapter implements only the factory shape, which a studio boot never invokes.
		senly = await createSenly<SenlyOptions>({
			appName: "queue-boot-test",
			baseURL: "http://127.0.0.1:0",
			database: unusedAdapterFactory,
			redis: ioRedisAdapter({
				// SAFETY: ioredis' overloaded signatures don't fit the adapter's structural client type, but the client is compatible.
				client: client as never,
			}),
			...options,
		} as never);
		const queues = await senly.$queues;
		if (!queues) throw new Error("createSenly built no queues");
		return queues;
	};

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
		process.env.SENLY_WEBHOOK_SECRET =
			"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
		resetRedis();
	});

	afterEach(async () => {
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
		if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
		else process.env.NODE_ENV = savedNodeEnv;
		if (savedSecret === undefined) delete process.env.SENLY_WEBHOOK_SECRET;
		else process.env.SENLY_WEBHOOK_SECRET = savedSecret;

		const queues = await senly?.$queues;
		await Promise.allSettled(
			Object.values(queues ?? {}).map((queue) => queue.close()),
		);
		senly = undefined;
		resetRedis();
	});

	it("applies the `queues` retention option to each queue's job defaults", async () => {
		const queues = await boot({
			queues: {
				webhook: {
					ttl: { completed: 120, failed: 240 },
					max: { completed: 7, failed: 9 },
				},
			},
		});

		expect(queues.webhook.defaultJobOptions).toMatchObject({
			removeOnComplete: { age: 120, count: 7 },
			removeOnFail: { age: 240, count: 9 },
		});
	});

	it("creates no email queue when no email adapter is configured", async () => {
		const queues = await boot({});

		expect(queues.email).toBeUndefined();
	});

	it("creates the email queue when an email adapter is configured", async () => {
		const queues = await boot({ email: recordingEmailAdapter });

		expect(queues.email?.name).toBe("senly-email-delivery");
	});
});
