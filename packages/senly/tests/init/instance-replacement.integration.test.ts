import { setDefaultTimeout } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";

import type { EmailAdapter } from "@senly/email";
import type { LoggerOptions } from "@senly/logger";
import { DARAJA_CATALOG_NETWORK } from "@senly/provider/catalog";
import { DARAJA_PROVIDER_ID } from "@senly/provider/daraja/protocol";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Queue } from "bullmq";
import type { WideEvent } from "evlog";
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
import { DEFAULT_VERSION } from "@/core/utils/version";
import { testDarajaProvider, darajaFixtureEnv } from "@/test-support/daraja";
import { emptyAdapterFactory } from "@/test-support/empty-adapter";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const describeRedis = redisUnavailableReason() ? describe.skip : describe;

const requestLogsOf = (event: WideEvent): Array<{ message?: string }> =>
	Array.isArray(event.requestLogs) ? event.requestLogs : [];

type CreateSenly = typeof CreateSenlyFn;

// Re-importing after resetModules is how bun --hot re-runs the app: fresh module state, same globalThis.
const freshModules = async () => {
	vi.resetModules();
	return {
		createSenly: (await import("@/core/init")).createSenly,
		closeRunningSenly: (await import("@/core/runtime/instance"))
			.closeRunningSenly,
	};
};

describeRedis("a Senly instance created again in the same process", () => {
	setDefaultTimeout(30_000);
	let redis: TestRedis;
	const clients: Redis[] = [];
	let closeRunning: (() => Promise<void>) | undefined;

	const connect = async () => {
		const client = new Redis({
			host: redis.host,
			port: redis.port,
			lazyConnect: true,
		});
		await client.connect();
		clients.push(client);
		return client;
	};

	const boot = async (
		createSenly: CreateSenly,
		logger: LoggerOptions,
		options: Partial<SenlyOptions> = {},
	): Promise<Payment<SenlyOptions>> => {
		const client = await connect();
		const senly = createSenly<SenlyOptions>({
			version: DEFAULT_VERSION,
			appName: "instance-replacement-test",
			baseURL: "http://127.0.0.1:0",
			database: emptyAdapterFactory,
			redis: ioRedisAdapter({ client }),
			telemetry: { enabled: false },
			logger,
			...options,
		});
		await senly.$context;
		return senly;
	};

	const recordingDrain = (events: WideEvent[]) => ({
		drains: [
			(event: WideEvent) => {
				events.push(event);
			},
		],
		pipeline: false as const,
	});

	const recordingEmail = (sent: string[]): EmailAdapter => ({
		async send(message) {
			sent.push(String(message.to));
			return { provider: "test", accepted: [String(message.to)] };
		},
	});

	const invoiceEmail = (to: string) => ({
		type: "invoice.finalized" as const,
		to,
		customer_id: "cus_1",
		data: {
			invoice_id: "inv_1",
			invoice_number: "INV-1",
			amount_due: 100,
		},
	});

	const workerCounts = async (senly: Payment<SenlyOptions>) => {
		const queues = await senly.$queues;
		if (!queues) throw new Error("createSenly built no queues");
		return Object.fromEntries(
			await Promise.all(
				Object.entries(queues).map(
					async ([name, queue]) =>
						[name, await queue.getWorkersCount()] as const,
				),
			),
		);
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
		vi.stubEnv("SENLY_STUDIO", undefined);
	});

	afterEach(async () => {
		await closeRunning?.();
		// Each test starts like a fresh process, with no warnings logged yet.
		Reflect.deleteProperty(globalThis, Symbol.for("senly.runtime"));
		vi.unstubAllEnvs();
	});

	it("keeps one set of workers after a hot reload re-runs createSenly", async () => {
		const first = await freshModules();
		await boot(first.createSenly, recordingDrain([]));

		const second = await freshModules();
		closeRunning = second.closeRunningSenly;
		const reloaded = await boot(second.createSenly, recordingDrain([]));

		const counts = await workerCounts(reloaded);
		expect(Object.keys(counts).length).toBeGreaterThan(0);
		for (const count of Object.values(counts)) expect(count).toBe(1);
	});

	it("replaces only workers on the same Redis database when a queue URL reloads", async () => {
		const url = `redis://${redis.host}:${redis.port}`;
		const first = await freshModules();
		await boot(first.createSenly, recordingDrain([]), {
			queueConnection: { url: `${url}/1` },
		});
		await boot(first.createSenly, recordingDrain([]), {
			queueConnection: { url: `${url}/2` },
		});

		const second = await freshModules();
		closeRunning = second.closeRunningSenly;
		const reloaded = await boot(second.createSenly, recordingDrain([]), {
			queueConnection: { url: `${url}?db=1` },
		});

		const workers = await (await reloaded.$queues)?.webhook.getWorkers();
		expect(workers?.map((worker) => worker.db).sort()).toEqual(["1", "2"]);
	});

	it("runs jobs with the reloaded instance's options after a hot reload", async () => {
		const oldSends: string[] = [];
		const newSends: string[] = [];
		const first = await freshModules();
		await boot(first.createSenly, recordingDrain([]), {
			email: recordingEmail(oldSends),
		});

		const second = await freshModules();
		closeRunning = second.closeRunningSenly;
		const reloaded = await boot(second.createSenly, recordingDrain([]), {
			email: recordingEmail(newSends),
		});
		const emailQueue = (await reloaded.$queues)?.email;
		if (!emailQueue) throw new Error("createSenly built no email queue");

		const recipients = Array.from(
			{ length: 10 },
			(_, index) => `customer${index}@acme.test`,
		);
		for (const to of recipients) {
			await emailQueue.add("send", invoiceEmail(to));
		}

		await vi.waitFor(() => expect(newSends).toHaveLength(10), {
			timeout: 15_000,
		});
		expect(newSends.toSorted()).toEqual(recipients.toSorted());
		expect(oldSends).toEqual([]);
	});

	it("keeps one set of workers when createSenly runs twice in one module graph", async () => {
		const { createSenly, closeRunningSenly } = await freshModules();
		closeRunning = closeRunningSenly;
		await boot(createSenly, recordingDrain([]));
		const again = await boot(createSenly, recordingDrain([]));

		const counts = await workerCounts(again);
		for (const count of Object.values(counts)) expect(count).toBe(1);
	});

	it("logs the missing email adapter warning once per process", async () => {
		const events: WideEvent[] = [];
		const first = await freshModules();
		const firstSenly = await boot(first.createSenly, recordingDrain(events));
		await firstSenly.logger.flush();

		const second = await freshModules();
		closeRunning = second.closeRunningSenly;
		const reloaded = await boot(second.createSenly, recordingDrain(events));
		await reloaded.logger.flush();

		expect(
			events.filter((event) => event.action === "email.disabled"),
		).toHaveLength(1);
	});

	it("retries a failing drain 3 times and calls onDrainError after a hot reload", async () => {
		const first = await freshModules();
		await boot(first.createSenly, recordingDrain([]));

		let attempts = 0;
		const drops: number[] = [];
		const second = await freshModules();
		closeRunning = second.closeRunningSenly;
		const reloaded = await boot(second.createSenly, {
			drains: [
				(event) => {
					const message = requestLogsOf(event)[0]?.message;
					if (message !== "dead drain probe") return;
					attempts += 1;
					throw new Error("dead drain");
				},
			],
			pipeline: {
				batch: { size: 5, intervalMs: 50 },
				retry: { maxAttempts: 3, backoff: "fixed", initialDelayMs: 10 },
			},
			onDrainError: (_error, droppedCount) => {
				drops.push(droppedCount);
			},
		});

		reloaded.logger.info("dead drain probe");
		await reloaded.logger.flush();

		expect(attempts).toBe(3);
		expect(drops).toEqual([1]);
	});

	it("shuts down the replaced instance's circuit breakers", async () => {
		const bucketTimers = new Set<unknown>();
		const setTimer = globalThis.setInterval;
		const clearTimer = globalThis.clearInterval;
		vi.spyOn(globalThis, "setInterval").mockImplementation(
			(handler: () => void, ms?: number) => {
				const timer = setTimer(handler, ms);
				if (ms === 10_000 || ms === 30_000) bucketTimers.add(timer);
				return timer;
			},
		);
		vi.spyOn(globalThis, "clearInterval").mockImplementation(
			(timer: Parameters<typeof clearInterval>[0]) => {
				bucketTimers.delete(timer);
				clearTimer(timer);
			},
		);

		try {
			const timersPerInstance: number[] = [];
			for (let reload = 0; reload < 3; reload += 1) {
				const modules = await freshModules();
				closeRunning = modules.closeRunningSenly;
				const senly = await boot(modules.createSenly, recordingDrain([]), {
					baseURL: "https://merchant.example",
					providers: { daraja: testDarajaProvider(darajaFixtureEnv()) },
				});
				const { paymentRegistry } = await senly.$context;
				paymentRegistry
					.calls(DARAJA_PROVIDER_ID)
					.breaker(DARAJA_CATALOG_NETWORK.id);
				timersPerInstance.push(bucketTimers.size);
			}

			expect(timersPerInstance[0]).toBeGreaterThan(0);
			expect(timersPerInstance).toEqual([
				timersPerInstance[0],
				timersPerInstance[0],
				timersPerInstance[0],
			]);
		} finally {
			vi.restoreAllMocks();
		}
	});

	it("lets the active job finish and starts no new job once close() is called", async () => {
		const started: string[] = [];
		const sent: string[] = [];
		const { promise: gate, resolve: release } = Promise.withResolvers<void>();
		const { createSenly, closeRunningSenly } = await freshModules();
		closeRunning = closeRunningSenly;
		const senly = await boot(createSenly, recordingDrain([]), {
			email: {
				async send(message) {
					started.push(String(message.to));
					await gate;
					sent.push(String(message.to));
					return { provider: "test", accepted: [String(message.to)] };
				},
			},
		});
		const emailQueue = (await senly.$queues)?.email;
		if (!emailQueue) throw new Error("createSenly built no email queue");
		const reader = new Queue(emailQueue.name, {
			connection: { host: redis.host, port: redis.port },
			prefix: emailQueue.opts.prefix,
		});

		try {
			await emailQueue.add("send", invoiceEmail("active@acme.test"));
			await vi.waitFor(() => expect(started).toEqual(["active@acme.test"]), {
				timeout: 10_000,
			});

			let closed = false;
			const closing = senly.close().then(() => {
				closed = true;
			});
			await vi.waitFor(
				async () => expect(await reader.getWorkersCount()).toBe(0),
				{ timeout: 10_000 },
			);
			const queued = await emailQueue.add(
				"send",
				invoiceEmail("queued@acme.test"),
			);
			await sleep(500);
			expect(closed).toBe(false);
			expect(started).toEqual(["active@acme.test"]);

			release();
			await closing;

			expect(sent).toEqual(["active@acme.test"]);
			expect(started).toEqual(["active@acme.test"]);
			expect(await reader.getJobState(String(queued.id))).toBe("waiting");
			await expect(senly.close()).resolves.toBeUndefined();
		} finally {
			release();
			await reader.close();
		}
	});

	it("leaves the new instance's workers running when the replaced instance is closed", async () => {
		const first = await freshModules();
		const replaced = await boot(first.createSenly, recordingDrain([]));
		const second = await freshModules();
		closeRunning = second.closeRunningSenly;
		const current = await boot(second.createSenly, recordingDrain([]));

		await replaced.close();

		const counts = await workerCounts(current);
		expect(Object.keys(counts).length).toBeGreaterThan(0);
		for (const count of Object.values(counts)) expect(count).toBe(1);
	});

	it("delivers buffered log records before close() resolves", async () => {
		const delivered: unknown[] = [];
		const { createSenly, closeRunningSenly } = await freshModules();
		closeRunning = closeRunningSenly;
		const senly = await boot(createSenly, {
			drains: [
				(event) => {
					delivered.push(requestLogsOf(event)[0]?.message);
				},
			],
			pipeline: { batch: { size: 1000, intervalMs: 60_000 } },
		});

		senly.logger.info("written before close");
		await senly.close();

		expect(delivered).toContain("written before close");
	});
});
