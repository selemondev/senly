import { setDefaultTimeout } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";

import type { LoggerOptions } from "@senly/logger";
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

import type { createSenly as CreateSenlyFn } from "@/core/init";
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
		throw new Error("replacement test never writes");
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
		throw new Error("replacement test never writes");
	},
	async delete() {
		throw new Error("replacement test never deletes");
	},
	async transaction(fn: () => Promise<void>) {
		await fn();
	},
});

type CreateSenly = typeof CreateSenlyFn;

const freshModules = async () => {
	vi.resetModules();
	return {
		createSenly: (await import("@/core/init")).createSenly,
		closeRunningSenly: (await import("@/core/runtime/instance"))
			.closeRunningSenly,
	};
};

const silentLogger: LoggerOptions = {
	drains: [() => {}],
	pipeline: false as const,
};

const invoiceEmail = (to: string) => ({
	type: "invoice.finalized" as const,
	to,
	customer_id: "cus_1",
	data: { invoice_id: "inv_1", invoice_number: "INV-1", amount_due: 100 },
});

describeRedis("Senly close() with jobs running", () => {
	setDefaultTimeout(60_000);
	let redis: TestRedis;
	const clients: Redis[] = [];
	let closeRunning: (() => Promise<void>) | undefined;

	const boot = async (
		createSenly: CreateSenly,
		options: Partial<SenlyOptions>,
	): Promise<Payment<SenlyOptions>> => {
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
			appName: "close-active-jobs-test",
			baseURL: "http://127.0.0.1:0",
			database: emptyAdapterFactory,
			redis: ioRedisAdapter({ client: client as never }),
			telemetry: { enabled: false },
			logger: silentLogger,
			...options,
		} as never) as Payment<SenlyOptions>;
		await senly.$context;
		return senly;
	};

	const readerFor = async (senly: Payment<SenlyOptions>) => {
		const emailQueue = (await senly.$queues)?.email;
		if (!emailQueue) throw new Error("createSenly built no email queue");
		return {
			emailQueue,
			reader: new Queue(emailQueue.name, {
				connection: { host: redis.host, port: redis.port },
				prefix: emailQueue.opts.prefix,
			}),
		};
	};

	beforeAll(async () => {
		redis = await createTestRedis();
	}, 60_000);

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
		vi.stubEnv("SENLY_STUDIO", undefined);
	});

	afterEach(async () => {
		await closeRunning?.();
		Reflect.deleteProperty(globalThis, Symbol.for("senly.runtime"));
		vi.unstubAllEnvs();
	});

	it("waits for 4 jobs running at once and finishes every one of them", async () => {
		const started: string[] = [];
		const sent: string[] = [];
		const { promise: gate, resolve: release } = Promise.withResolvers<void>();
		const { createSenly, closeRunningSenly } = await freshModules();
		closeRunning = closeRunningSenly;
		const senly = await boot(createSenly, {
			email: {
				async send(message) {
					started.push(String(message.to));
					await gate;
					sent.push(String(message.to));
					return { provider: "test", accepted: [String(message.to)] };
				},
			},
		});
		const { emailQueue, reader } = await readerFor(senly);
		const recipients = ["a", "b", "c", "d"].map((name) => `${name}@acme.test`);

		try {
			for (const to of recipients) {
				await emailQueue.add("send", invoiceEmail(to));
			}
			await vi.waitFor(() => expect(started).toHaveLength(4), {
				timeout: 10_000,
			});

			let closed = false;
			const closing = senly.close().then(() => {
				closed = true;
			});
			await sleep(500);
			expect(closed).toBe(false);
			expect(await reader.getJobCounts("active")).toEqual({ active: 4 });

			release();
			await closing;

			expect(sent.toSorted()).toEqual(recipients);
			expect(await reader.getJobCounts("active", "failed", "delayed")).toEqual({
				active: 0,
				failed: 0,
				delayed: 0,
			});
		} finally {
			release();
			await reader.close();
		}
	});

	it("leaves a job that fails after close() started in the queue for a retry", async () => {
		const started: string[] = [];
		const { promise: gate, resolve: release } = Promise.withResolvers<void>();
		const { createSenly, closeRunningSenly } = await freshModules();
		closeRunning = closeRunningSenly;
		const senly = await boot(createSenly, {
			email: {
				async send(message) {
					started.push(String(message.to));
					await gate;
					throw new Error("smtp connection reset");
				},
			},
		});
		const { emailQueue, reader } = await readerFor(senly);

		try {
			const job = await emailQueue.add("send", invoiceEmail("retry@acme.test"));
			await vi.waitFor(() => expect(started).toHaveLength(1), {
				timeout: 10_000,
			});

			const closing = senly.close();
			release();
			await closing;

			expect(started).toEqual(["retry@acme.test"]);
			expect(await reader.getJobState(String(job.id))).toBe("delayed");
		} finally {
			release();
			await reader.close();
		}
	});

	it("resolves two close() calls made while a job runs only after that job ends", async () => {
		const started: string[] = [];
		const { promise: gate, resolve: release } = Promise.withResolvers<void>();
		const { createSenly, closeRunningSenly } = await freshModules();
		closeRunning = closeRunningSenly;
		const senly = await boot(createSenly, {
			email: {
				async send(message) {
					started.push(String(message.to));
					await gate;
					return { provider: "test", accepted: [String(message.to)] };
				},
			},
		});
		const { emailQueue, reader } = await readerFor(senly);

		try {
			await emailQueue.add("send", invoiceEmail("twice@acme.test"));
			await vi.waitFor(() => expect(started).toHaveLength(1), {
				timeout: 10_000,
			});

			const settled: string[] = [];
			const first = senly.close().then(() => settled.push("first"));
			const second = senly.close().then(() => settled.push("second"));
			await sleep(500);
			expect(settled).toEqual([]);

			release();
			await Promise.all([first, second]);

			expect(settled.toSorted()).toEqual(["first", "second"]);
			expect(await reader.getJobCounts("active")).toEqual({ active: 0 });
		} finally {
			release();
			await reader.close();
		}
	});
});
