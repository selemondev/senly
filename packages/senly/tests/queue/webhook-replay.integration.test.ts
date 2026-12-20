import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { EventsEnum, WebHookStatus } from "@senly/shared";
import { type Job, UnrecoverableError, Worker } from "bullmq";
import { Redis } from "ioredis";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { replayWebhookDelivery } from "@/core/api/routes/webhook-deliveries/index";
import { stripPrefix } from "@/core/db/utils";
import { MAX_WEBHOOK_ATTEMPTS } from "@/core/queue/constant";
import {
	enqueueWebhookDelivery,
	replayWebhookDeliveryJob,
} from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	reconcileWebhookDeliveries,
	settleFailedWebhookDeliveryJob,
} from "@/core/queue/workers/worker.config";
import { webhookEndpointCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	WebhookJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { withEndpointSecret } from "@/test-support/endpoint-secret";
import { INVOICE_PAID_DATA } from "@/test-support/event-data";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	update: passthrough,
});

describe.skipIf(skip !== null)(
	"webhook delivery replay (real BullMQ + Postgres)",
	() => {
		setDefaultTimeout(60_000);
		let database: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;

		beforeAll(async () => {
			database = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-webhook-replay-${randomUUID().slice(0, 8)}`,
			});
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await database?.teardown();
		});

		beforeEach(async () => {
			await queues.webhook.obliterate({ force: true });
			await database.reset();
		});

		const seedDelivery = async () => {
			const endpoint = await database.internalAdapter.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: `https://hooks.example.com/${randomUUID()}`,
						enabled_events: [EventsEnum.INVOICE_PAID],
						api_version: DEFAULT_VERSION,
					}),
				),
			);
			const event = await database.internalAdapter.createEvent({
				type: EventsEnum.INVOICE_PAID,
				data: INVOICE_PAID_DATA,
				object_type: "invoice",
				object_id: `in_${randomUUID()}`,
				api_version: DEFAULT_VERSION,
			});
			const delivery = await database.internalAdapter.createWebhookDelivery({
				endpoint_id: stripPrefix(endpoint.id),
				event_id: stripPrefix(event.id),
				url: endpoint.url,
				payload: { id: event.id, type: EventsEnum.INVOICE_PAID },
			});
			const jobData = {
				delivery_id: delivery.id,
				endpoint_id: stripPrefix(delivery.endpoint_id),
				event_id: stripPrefix(delivery.event_id),
				url: delivery.url,
				payload: delivery.payload,
				event_type: EventsEnum.INVOICE_PAID,
				api_version: DEFAULT_VERSION,
				trigger: delivery.trigger,
			};
			return { delivery, jobData };
		};

		const finishFirstJob = async (
			jobData: Parameters<typeof enqueueWebhookDelivery>[1],
			outcome: "failed" | "completed",
		) => {
			const jobId = `wh-${jobData.delivery_id}`;
			const finished = Promise.withResolvers<void>();
			const worker = new Worker(
				queues.webhook.name,
				async () => {
					if (outcome === "failed") {
						throw new UnrecoverableError("HTTP 500: endpoint down");
					}
				},
				{ connection: redis.connection, autorun: false },
			);
			const onDone = (job: Job | undefined) => {
				if (job?.id === jobId) finished.resolve();
			};
			worker.on("failed", onDone);
			worker.on("completed", onDone);
			await enqueueWebhookDelivery(queues, jobData);
			void worker.run();
			await finished.promise;
			await worker.close();
			expect(await queues.webhook.getJobState(jobId)).toBe(outcome);
		};

		// SAFETY: replayWebhookDelivery returns a callable endpoint matching DirectEndpoint.
		const replayRoute = replayWebhookDelivery(rateLimiters) as DirectEndpoint;
		const replay = async (deliveryId: string): Promise<Response> => {
			// SAFETY: calling with asResponse: true returns a Response.
			return (await replayRoute({
				params: { id: deliveryId },
				context: partialFake<PaymentContext>({
					version: DEFAULT_VERSION,
					options: { version: DEFAULT_VERSION },
					internalAdapter: database.internalAdapter,
					internalQueues: queues,
				}),
				asResponse: true,
			})) as Response;
		};

		test.each([
			["failed", WebHookStatus.FAILED],
			["completed", WebHookStatus.SUCCEEDED],
		] as const)(
			"a delivery whose job %s is queued again on replay",
			async (outcome, finalStatus) => {
				const { delivery, jobData } = await seedDelivery();
				await finishFirstJob(jobData, outcome);
				await database.internalAdapter.updateWebhookDeliveryStatusIfCurrent(
					stripPrefix(delivery.id),
					[WebHookStatus.PENDING],
					{ status: finalStatus },
				);

				const response = await replay(delivery.id);

				expect(response.status).toBe(200);
				expect(await queues.webhook.getJobState(`wh-${delivery.id}`)).toBe(
					"waiting",
				);
				const row = await database.internalAdapter.findWebhookDeliveryById(
					stripPrefix(delivery.id),
				);
				expect(row?.status).toBe(WebHookStatus.PENDING);
			},
		);

		test("a delivery being sent refuses replay with 409 and keeps its job", async () => {
			const { delivery, jobData } = await seedDelivery();
			await finishFirstJob(jobData, "completed");
			await database.internalAdapter.updateWebhookDeliveryStatusIfCurrent(
				stripPrefix(delivery.id),
				[WebHookStatus.PENDING],
				{ status: WebHookStatus.PROCESSING },
			);

			await expect(replay(delivery.id)).rejects.toMatchObject({
				cause: {
					statusCode: 409,
					errorCode: "WEBHOOK_DELIVERY_IN_PROGRESS",
				},
			});

			const row = await database.internalAdapter.findWebhookDeliveryById(
				stripPrefix(delivery.id),
			);
			expect(row?.status).toBe(WebHookStatus.PROCESSING);
			expect(await queues.webhook.getJobState(`wh-${delivery.id}`)).toBe(
				"completed",
			);
		});

		test("12 concurrent replays leave one waiting job", async () => {
			const { delivery, jobData } = await seedDelivery();
			await finishFirstJob(jobData, "failed");
			await database.internalAdapter.updateWebhookDeliveryStatusIfCurrent(
				stripPrefix(delivery.id),
				[WebHookStatus.PENDING],
				{ status: WebHookStatus.FAILED },
			);

			const responses = await Promise.all(
				Array.from({ length: 12 }, () => replay(delivery.id)),
			);

			expect(responses.map((response) => response.status)).toEqual(
				Array(12).fill(200),
			);
			const waiting = await queues.webhook.getJobs(["waiting"]);
			expect(
				waiting.filter((job) => job.data.type === "delivery"),
			).toHaveLength(1);
		});

		const exhaustAttempts = async (
			jobData: Parameters<typeof enqueueWebhookDelivery>[1],
			targetQueues: InternalQueues = queues,
			lostAttemptWrite?: number,
		) => {
			const exhausted = Promise.withResolvers<Job<WebhookJobData>>();
			const worker = new Worker<WebhookJobData>(
				targetQueues.webhook.name,
				async (job) => {
					if (job.attemptsMade + 1 !== lostAttemptWrite) {
						await database.internalAdapter.updateWebhookDeliveryStatusIfCurrent(
							stripPrefix(jobData.delivery_id),
							[WebHookStatus.PENDING, WebHookStatus.RETRYING],
							{
								status:
									job.attemptsMade + 1 >= MAX_WEBHOOK_ATTEMPTS
										? WebHookStatus.FAILED
										: WebHookStatus.RETRYING,
								headers: {},
								attempts: job.attemptsMade + 1,
							},
						);
					}
					throw new Error("socket hang up");
				},
				{ connection: redis.connection, autorun: false },
			);
			worker.on("failed", (job) => {
				if (job && job.attemptsMade >= MAX_WEBHOOK_ATTEMPTS) {
					exhausted.resolve(job);
				}
			});
			await enqueueWebhookDelivery(targetQueues, jobData, {
				backoff: { type: "fixed", delay: 0 },
			});
			void worker.run();
			const job = await exhausted.promise;
			await worker.close();
			return job;
		};

		const deliveryStatus = async (deliveryId: string) =>
			(
				await database.internalAdapter.findWebhookDeliveryById(
					stripPrefix(deliveryId),
				)
			)?.status;

		test.each([
			["no replay", WebHookStatus.FAILED, false],
			["a replay before the handler runs", WebHookStatus.PENDING, true],
		] as const)(
			"the last failed attempt of a delivery with %s leaves it %s",
			async (_label, expectedStatus, replayFirst) => {
				const { delivery, jobData } = await seedDelivery();
				const exhaustedJob = await exhaustAttempts(jobData);

				if (replayFirst) {
					expect((await replay(delivery.id)).status).toBe(200);
				}
				await settleFailedWebhookDeliveryJob(
					exhaustedJob,
					database.internalAdapter,
					new Error("socket hang up"),
				);

				const row = await database.internalAdapter.findWebhookDeliveryById(
					stripPrefix(delivery.id),
				);
				expect(row?.status).toBe(expectedStatus);
				expect(await queues.webhook.getJobState(`wh-${delivery.id}`)).toBe(
					replayFirst ? "waiting" : "failed",
				);
			},
		);

		test("an exhausted delivery on a queue that keeps no failed jobs is marked FAILED", async () => {
			const keepNoFailed = createQueues(
				{
					connection: redis.connection,
					prefix: `test-webhook-no-failed-${randomUUID().slice(0, 8)}`,
				},
				{
					webhook: {
						ttl: { completed: 86_400, failed: 0 },
						max: { completed: 10_000, failed: 0 },
					},
				},
			);
			try {
				const { delivery, jobData } = await seedDelivery();
				const exhaustedJob = await exhaustAttempts(jobData, keepNoFailed);
				expect(
					await keepNoFailed.webhook.getJob(`wh-${delivery.id}`),
				).toBeUndefined();

				await settleFailedWebhookDeliveryJob(
					exhaustedJob,
					database.internalAdapter,
					new Error("socket hang up"),
				);

				expect(await deliveryStatus(delivery.id)).toBe(WebHookStatus.FAILED);
			} finally {
				await Promise.allSettled(
					Object.values(keepNoFailed).map((queue) => queue.close()),
				);
			}
		});

		test("a replay committed before the last failure is recorded, while the old job is still stored, stays PENDING and queues a new job", async () => {
			const { delivery, jobData } = await seedDelivery();
			const exhaustedJob = await exhaustAttempts(jobData);

			await database.internalAdapter.retryWebhookDelivery(
				stripPrefix(delivery.id),
			);
			expect(await queues.webhook.getJobState(`wh-${delivery.id}`)).toBe(
				"failed",
			);
			await settleFailedWebhookDeliveryJob(
				exhaustedJob,
				database.internalAdapter,
				new Error("socket hang up"),
			);
			await replayWebhookDeliveryJob(queues, jobData);

			expect(await deliveryStatus(delivery.id)).toBe(WebHookStatus.PENDING);
			expect(await queues.webhook.getJobState(`wh-${delivery.id}`)).toBe(
				"waiting",
			);
		});

		test.each([
			["10 seconds", "failed", 10_000],
			["2 minutes", "waiting", 120_000],
		] as const)(
			"reconcile of a RETRYING delivery whose last attempt write was lost and whose job failed %s ago leaves the job %s",
			async (_age, expectedState, ageMs) => {
				const { delivery, jobData } = await seedDelivery();
				const exhaustedJob = await exhaustAttempts(
					jobData,
					queues,
					MAX_WEBHOOK_ATTEMPTS,
				);
				await settleFailedWebhookDeliveryJob(
					exhaustedJob,
					database.internalAdapter,
					new Error("socket hang up"),
				);
				expect(await deliveryStatus(delivery.id)).toBe(WebHookStatus.RETRYING);
				const client = new Redis({ host: redis.host, port: redis.port });
				try {
					await client.hset(
						`${queues.webhook.qualifiedName}:wh-${delivery.id}`,
						"finishedOn",
						String(Date.now() - ageMs),
					);
				} finally {
					client.disconnect();
				}

				await reconcileWebhookDeliveries(database.internalAdapter, queues);

				expect(await queues.webhook.getJobState(`wh-${delivery.id}`)).toBe(
					expectedState,
				);
			},
		);

		test("reconcile queues a new job for a stale PROCESSING delivery whose job completed", async () => {
			const { delivery, jobData } = await seedDelivery();
			await finishFirstJob(jobData, "completed");
			await database.pool.query(
				`update webhook_deliveries set status = 'PROCESSING',
				   updated_at = now() - interval '1 hour' where id = $1`,
				[stripPrefix(delivery.id)],
			);

			await reconcileWebhookDeliveries(database.internalAdapter, queues);

			expect(await deliveryStatus(delivery.id)).toBe(WebHookStatus.PENDING);
			expect(await queues.webhook.getJobState(`wh-${delivery.id}`)).toBe(
				"waiting",
			);
		});

		test("reconcile keeps the waiting job of a PENDING delivery", async () => {
			const { delivery, jobData } = await seedDelivery();
			const queued = await enqueueWebhookDelivery(queues, jobData);

			await reconcileWebhookDeliveries(database.internalAdapter, queues);

			const current = await queues.webhook.getJob(`wh-${delivery.id}`);
			expect(current?.timestamp).toBe(queued.timestamp);
			expect(await current?.getState()).toBe("waiting");
		});
	},
);
