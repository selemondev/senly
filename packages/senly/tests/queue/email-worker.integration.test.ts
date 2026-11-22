import { EmailDeliveryError } from "@senly/email";
import type { EmailAdapter, SendParams } from "@senly/email";
import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import type { LogDrainRecord } from "@senly/logger";
import { EmailDeliveryStatus } from "@senly/shared";
import type { Job } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	setDefaultTimeout,
	vi,
} from "vitest";

import type { ProviderCircuitBreakers } from "@/core/circuit-breaker";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import {
	createWorkers,
	shutdownWorkers,
} from "@/core/queue/workers/worker.config";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type {
	EmailJobData,
	InternalQueues,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createTestDarajaAdapter } from "@/test-support/daraja";
import type { TestDatabase } from "@/test-support/pg-harness";
import { createTestDatabase } from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const INVOICE_PAID: EmailJobData = {
	type: "invoice.paid",
	to: "wanjiku@example.com",
	customer_id: "cus_01a1c1d5-0000-7000-8000-000000000001",
	data: {
		invoice_id: "in_email_worker",
		invoice_number: "INV-0042",
		amount_paid: 150_000,
		receipt_link: null,
	},
};

describe.skipIf(redisUnavailableReason() !== null)(
	"email worker (real BullMQ)",
	() => {
		setDefaultTimeout(60_000);
		let redis: TestRedis;
		let kit: TestDatabase;
		let queues: InternalQueues;
		let workers: WorkerInstances;
		let send: (params: Readonly<SendParams>) => Promise<void>;
		const sent: Readonly<SendParams>[] = [];
		const createEmailDelivery = vi.fn().mockResolvedValue({});
		const logged: LogDrainRecord[] = [];

		const emailAdapter: EmailAdapter = {
			async send(params) {
				sent.push(params);
				await send(params);
				return { provider: "test", accepted: [String(params.to)] };
			},
		};

		const settle = async (job: Job | null): Promise<string> => {
			const worker = workers.email;
			if (!job || !worker) throw new Error("email job or worker missing");
			const { promise, resolve } = Promise.withResolvers<void>();
			const onSettled = (settled: Job | undefined) => {
				if (settled?.id === job.id) resolve();
			};
			worker.on("completed", onSettled);
			worker.on("failed", onSettled);
			try {
				const state = await job.getState();
				if (state === "waiting" || state === "active") await promise;
				return await job.getState();
			} finally {
				worker.off("completed", onSettled);
				worker.off("failed", onSettled);
			}
		};

		beforeAll(async () => {
			await initRuntimeLogger("email-worker-test", {
				drain: (batch) => {
					logged.push(...batch);
				},
			});
			redis = await createTestRedis();
			kit = await createTestDatabase();
			const prefix = `test-email-${Math.trunc(process.hrtime()[1]).toString(36)}`;
			queues = createQueues({
				connection: redis.connection,
				prefix,
				email: true,
			});
			// SAFETY: only email jobs run, so the context, billing, Daraja and breaker dependencies are never read.
			workers = createWorkers({
				context: {
					options: { redis: {} },
					logger: {
						debug: () => {},
						info: () => {},
						warn: () => {},
						error: () => {},
					},
				} as unknown as PaymentContext,
				connection: redis.connection,
				prefix,
				adapter: kit.adapter,
				internalAdapter: Object.assign({} as InternalAdapter, {
					createEmailDelivery,
				}),
				darajaAdapter: createTestDarajaAdapter({}),
				breakers: {} as ProviderCircuitBreakers,
				queues,
				apiVersion: DEFAULT_VERSION,
				webhookSecret: "test_webhook_secret",
				emailAdapter,
			});
			await workers.email?.waitUntilReady();
		}, 120_000);

		afterAll(async () => {
			if (workers) await shutdownWorkers(workers);
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(() => {
			sent.length = 0;
			logged.length = 0;
			createEmailDelivery.mockClear();
			send = async () => undefined;
		});

		test("formats the invoice.paid amount as KES", async () => {
			const state = await settle(await enqueueEmail(queues, INVOICE_PAID));

			expect(state).toBe("completed");
			expect(sent).toHaveLength(1);
			expect(sent[0]?.text).toContain("KES 1,500.00");
			expect(sent[0]?.html).toContain("KES 1,500.00");
			expect(sent[0]?.text).not.toContain("150000");
		});

		test("fails a non-retryable delivery error on the first attempt", async () => {
			send = async () => {
				throw new EmailDeliveryError("Invalid recipient address", {
					provider: "test",
					retryable: false,
				});
			};

			const job = await enqueueEmail(queues, INVOICE_PAID);
			const state = await settle(job);

			expect(state).toBe("failed");
			expect(sent).toHaveLength(1);
			const failed = await queues.email?.getJob(job?.id ?? "");
			expect(failed?.attemptsMade).toBe(1);
			expect(failed?.failedReason).toBe("Invalid recipient address");
		});

		test("leaves one failed job and one log line for a permanent error", async () => {
			send = async () => {
				throw new EmailDeliveryError("Sender address is not verified", {
					provider: "test",
					retryable: false,
				});
			};
			const failedBefore = (await queues.email?.getFailedCount()) ?? 0;

			const state = await settle(await enqueueEmail(queues, INVOICE_PAID));
			await flushRuntimeLogs();

			expect(state).toBe("failed");
			expect(sent).toHaveLength(1);
			expect(await queues.email?.getFailedCount()).toBe(failedBefore + 1);
			const lines = logged.filter((record) =>
				JSON.stringify(record.event).includes("Sender address is not verified"),
			);
			expect(lines).toHaveLength(1);
		});

		test("schedules a retry for a retryable delivery error", async () => {
			send = async () => {
				throw new EmailDeliveryError("Provider timed out", {
					provider: "test",
					retryable: true,
				});
			};

			const state = await settle(await enqueueEmail(queues, INVOICE_PAID));

			expect(state).toBe("delayed");
			expect(sent).toHaveLength(1);
		});

		test("retries an unknown email type and records one failed delivery once retries run out", async () => {
			const job = await queues.email?.add(
				"email",
				Object.assign({ ...INVOICE_PAID }, { type: "invoice.newer_type" }),
				{ attempts: 2, backoff: { type: "fixed", delay: 50 } },
			);

			expect(await settle(job ?? null)).toBe("delayed");
			expect(createEmailDelivery).not.toHaveBeenCalled();
			await vi.waitFor(
				async () => {
					expect(await job?.getState()).toBe("failed");
				},
				{ timeout: 15_000, interval: 50 },
			);

			expect(sent).toHaveLength(0);
			expect(createEmailDelivery).toHaveBeenCalledExactlyOnceWith({
				customer_id: "01a1c1d5-0000-7000-8000-000000000001",
				type: "invoice.newer_type",
				recipient: "wanjiku@example.com",
				provider: null,
				provider_message_id: null,
				status: EmailDeliveryStatus.FAILED,
				error: "Unknown email type: invoice.newer_type",
				test_clock_id: null,
				data: null,
				clock_time: null,
			});
		});
	},
);
