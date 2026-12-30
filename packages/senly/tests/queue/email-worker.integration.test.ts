import { setDefaultTimeout } from "bun:test";

import { EmailDeliveryError } from "@senly/email";
import type { EmailAdapter, SendParams } from "@senly/email";
import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import type { LogDrainRecord } from "@senly/logger";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import type { Job } from "bullmq";
import { Redis } from "ioredis";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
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
import { partialFake } from "@/test-support/partial-fake";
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
		let client: Redis;
		let renders = 0;
		let queues: InternalQueues;
		let workers: WorkerInstances;
		let send: (params: Readonly<SendParams>) => Promise<void>;
		const sent: Readonly<SendParams>[] = [];
		const logged: LogDrainRecord[] = [];

		const emailAdapter: EmailAdapter = {
			provider: "test",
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
			client = new Redis({ host: redis.host, port: redis.port });
			kit = await createTestDatabase();
			const prefix = `test-email-${Math.trunc(process.hrtime()[1]).toString(36)}`;
			queues = createQueues({
				connection: redis.connection,
				prefix,
				email: true,
			});
			// SAFETY: only email jobs run, so the context, billing and breaker dependencies are never read.
			workers = createWorkers({
				context: partialFake<PaymentContext>({
					secret: "test-secret-for-email-worker",
					options: {
						redis: ioRedisAdapter({ client }),
						emailWriters: {
							"invoice.paid": (_, { defaults }) => ({
								...defaults,
								subject: `Private receipt ${++renders}`,
							}),
						},
					},
					logger: {
						info: () => {},
						warn: () => {},
						error: () => {},
					},
				}),
				connection: redis.connection,
				prefix,
				adapter: kit.adapter,
				internalAdapter: {} as InternalAdapter,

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
			client?.disconnect();
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(() => {
			sent.length = 0;
			renders = 0;
			emailAdapter.deliveryScope = "merchant";
			emailAdapter.supportsIdempotency = true;
			logged.length = 0;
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

		test("a lost acknowledgement retries the saved receipt, while an intentional resend has a new key", async () => {
			send = async () => {
				throw new EmailDeliveryError("Timed out", {
					provider: "test",
					deliveryUnknown: true,
				});
			};
			const first = await enqueueEmail(queues, INVOICE_PAID, {
				jobId: "large-" + "x".repeat(200),
				attempts: 1,
			});
			expect(await settle(first)).toBe("failed");
			const retry = await queues.email?.getJob(first?.id ?? "");
			if (!retry) throw new Error("Missing failed receipt");
			expect(JSON.stringify(retry.data)).not.toContain("Private receipt");
			await client.set(
				`senly:coord:email:send:${retry.id}`,
				JSON.stringify("stalled-worker"),
			);
			send = async () => undefined;
			await retry.retry("failed");
			expect(await settle(retry)).toBe("completed");
			expect(sent[0]?.idempotencyKey).toMatch(/^[a-zA-Z0-9_-]{1,128}$/);
			expect(sent[1]).toEqual(sent[0]);
			expect(sent[1]?.subject).toBe("Private receipt 1");
			expect(await settle(await enqueueEmail(queues, INVOICE_PAID))).toBe(
				"completed",
			);
			expect(sent[2]?.idempotencyKey).not.toBe(sent[0]?.idempotencyKey);
			expect(sent[2]?.subject).toBe("Private receipt 2");
		});

		test.each(["another account", "an unkeyed adapter"])(
			"a failed receipt cannot be replayed through %s",
			async (change) => {
				send = async () => {
					throw new Error("Missing response");
				};
				const first = await enqueueEmail(queues, INVOICE_PAID, { attempts: 1 });
				expect(await settle(first)).toBe("failed");
				const retry = await queues.email?.getJob(first?.id ?? "");
				if (!retry) throw new Error("Missing failed receipt");
				if (change === "another account")
					emailAdapter.deliveryScope = "another-merchant";
				else emailAdapter.supportsIdempotency = false;
				send = async () => undefined;
				await retry.retry("failed");
				expect(await settle(retry)).toBe("failed");
				expect(sent).toHaveLength(1);
			},
		);

		test("a permanent alert rejection stops after one keyed submission", async () => {
			send = async () => {
				throw new EmailDeliveryError("Out of credits", {
					provider: "test",
					retryable: false,
				});
			};
			const job = await queues.email?.add("email:webhook.alert", {
				type: "webhook.alert",
				to: "ops@example.com",
				endpointId: "endpoint-1",
				state: "disabled",
				status: 410,
			});
			expect(await settle(job ?? null)).toBe("failed");
			expect(sent).toHaveLength(1);
			expect(sent[0]?.idempotencyKey).toBeTruthy();
			expect(sent[0]?.text).toContain("endpoint-1");
		});

		test.each([
			new EmailDeliveryError("Timed out", {
				provider: "test",
				deliveryUnknown: true,
			}),
			new TypeError("fetch failed"),
		])(
			"an unkeyed send that throws %s requires confirmation",
			async (failure) => {
				emailAdapter.supportsIdempotency = false;
				send = async () => {
					throw failure;
				};
				const job = await enqueueEmail(queues, INVOICE_PAID);
				expect(await settle(job)).toBe("failed");
				expect(
					(await queues.email?.getJob(job?.id ?? ""))?.failedReason,
				).toContain("delivery is unconfirmed");
				expect(sent).toHaveLength(1);
			},
		);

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

		test("fails an unknown email type on its first attempt without sending", async () => {
			const job = await queues.email?.add(
				"email",
				Object.assign({ ...INVOICE_PAID }, { type: "invoice.newer_type" }),
				{ attempts: 2, backoff: { type: "fixed", delay: 50 } },
			);
			const message = `Unknown ${queues.email?.name} job type: invoice.newer_type`;

			expect(await settle(job ?? null)).toBe("failed");
			await flushRuntimeLogs();

			const failed = await queues.email?.getJob(job?.id ?? "");
			expect(failed?.attemptsMade).toBe(1);
			expect(failed?.failedReason).toBe(message);
			expect(sent).toHaveLength(0);
			const lines = logged.filter((record) => {
				const event = JSON.stringify(record.event);
				return (
					event.includes(message) &&
					event.includes('"job_type":"invoice.newer_type"')
				);
			});
			expect(lines).toHaveLength(1);
		});
	},
);
