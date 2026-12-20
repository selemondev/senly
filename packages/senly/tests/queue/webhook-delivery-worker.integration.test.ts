import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { EventsEnum, WebHookStatus } from "@senly/shared";
import type { Job } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import { stripPrefix } from "@/core/db/utils";
import { MAX_WEBHOOK_ATTEMPTS } from "@/core/queue/constant";
import { enqueueWebhookDelivery } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import { createWorkers } from "@/core/queue/workers/worker.config";
import { webhookEndpointCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createTestDarajaAdapter } from "@/test-support/daraja";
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

describe.skipIf(skip !== null)(
	"webhook delivery worker statuses (real BullMQ + Postgres)",
	() => {
		setDefaultTimeout(60_000);
		let database: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let workers: WorkerInstances;

		beforeAll(async () => {
			database = await createTestDatabase();
			redis = await createTestRedis();
			const prefix = `test-webhook-worker-${randomUUID().slice(0, 8)}`;
			queues = createQueues({ connection: redis.connection, prefix });
			await database.pool.query(`
				create table webhook_delivery_status_log (
					seq serial primary key,
					delivery_id text not null,
					status text not null,
					attempts integer not null
				);
				create function log_webhook_delivery_status() returns trigger as $$
				begin
					insert into webhook_delivery_status_log (delivery_id, status, attempts)
					values (new.id::text, new.status::text, new.attempts);
					return new;
				end
				$$ language plpgsql;
				create trigger webhook_delivery_status_log
					after update of status, attempts on webhook_deliveries
					for each row execute function log_webhook_delivery_status();
			`);
			workers = createWorkers({
				context: partialFake<PaymentContext>({
					options: { version: DEFAULT_VERSION },
					version: DEFAULT_VERSION,
					adapter: database.adapter,
					internalAdapter: database.internalAdapter,
					runtimeEvents: { emit: <T>(value: T) => value },
					plugins: [],
					pluginEvents: {},
					logger: {
						info: () => {},
						warn: () => {},
						error: () => {},
					},
				}),
				connection: redis.connection,
				prefix,
				adapter: database.adapter,
				internalAdapter: database.internalAdapter,
				darajaAdapter: createTestDarajaAdapter({}),
				breakers: createProviderCircuitBreakers(),
				queues,
				apiVersion: DEFAULT_VERSION,
				webhookSecret: "test_webhook_secret",
			});
			await workers.webhook.waitUntilReady();
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(workers ?? {}).map((worker) => worker?.close()),
			);
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await database?.teardown();
		});

		beforeEach(async () => {
			await database.reset();
			await database.pool.query("truncate webhook_delivery_status_log");
		});

		const seedUnreachableDelivery = async () => {
			const endpoint = await database.internalAdapter.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: `https://${randomUUID()}.invalid/hooks`,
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
			return {
				delivery,
				jobData: {
					delivery_id: delivery.id,
					endpoint_id: stripPrefix(delivery.endpoint_id),
				},
			};
		};

		const failedAttempt = (jobId: string, attemptsMade: number) => {
			const failed = Promise.withResolvers<Job>();
			const onFailed = (job: Job | undefined) => {
				if (job?.id === jobId && job.attemptsMade >= attemptsMade) {
					workers.webhook.off("failed", onFailed);
					failed.resolve(job);
				}
			};
			workers.webhook.on("failed", onFailed);
			return failed.promise;
		};

		const statusLog = async (deliveryId: string) =>
			(
				await database.pool.query<{ status: string; attempts: number }>(
					"select status, attempts from webhook_delivery_status_log where delivery_id = $1 order by seq",
					[stripPrefix(deliveryId)],
				)
			).rows;

		const settled = async (
			deliveryId: string,
			done: (row: { status: string; next_retry_at: number | null }) => boolean,
		) => {
			for (let poll = 0; poll < 100; poll++) {
				const row = await database.internalAdapter.findWebhookDeliveryById(
					stripPrefix(deliveryId),
				);
				if (row && done(row)) return row;
				await delay(50);
			}
			throw new Error(`Delivery ${deliveryId} never settled`);
		};

		test("a failed first attempt leaves the delivery RETRYING with its next attempt time", async () => {
			const { delivery, jobData } = await seedUnreachableDelivery();
			const firstFailure = failedAttempt(`wh-${delivery.id}`, 1);

			await enqueueWebhookDelivery(queues, jobData);
			await firstFailure;

			const row = await settled(
				delivery.id,
				(current) => current.next_retry_at !== null,
			);
			expect(row).toMatchObject({
				status: WebHookStatus.RETRYING,
				attempts: 1,
			});
			expect(row.next_retry_at).toBeGreaterThan(Date.now() / 1000);
		});

		test("the last failed attempt writes FAILED directly, never a retryable status", async () => {
			const { delivery, jobData } = await seedUnreachableDelivery();
			const lastFailure = failedAttempt(
				`wh-${delivery.id}`,
				MAX_WEBHOOK_ATTEMPTS,
			);

			await enqueueWebhookDelivery(queues, jobData, {
				backoff: { type: "fixed", delay: 0 },
			});
			await lastFailure;
			await settled(
				delivery.id,
				(current) => current.status === WebHookStatus.FAILED,
			);

			const lastAttemptWrites = (await statusLog(delivery.id)).filter(
				(write) => write.attempts === MAX_WEBHOOK_ATTEMPTS,
			);
			expect(lastAttemptWrites.map((write) => write.status)).toEqual([
				WebHookStatus.PROCESSING,
				WebHookStatus.FAILED,
			]);
		});

		test("a job of an unknown type fails on its first attempt without retrying", async () => {
			// SAFETY: the job type is deliberately outside the WebhookJobData union.
			const job = await queues.webhook.add(
				"mystery",
				{
					type: "mystery_sweep",
					data: { delivery_id: "missing" },
				} as never,
				{ attempts: 3, backoff: { type: "fixed", delay: 50 } },
			);

			let state = await job.getState();
			for (let poll = 0; poll < 100 && state !== "failed"; poll++) {
				await delay(50);
				state = await job.getState();
			}
			const stored = await queues.webhook.getJob(job.id ?? "");

			expect(state).toBe("failed");
			expect(stored?.attemptsMade).toBe(1);
			expect(stored?.attemptsStarted).toBe(1);
			expect(stored?.failedReason).toBe(
				`Unknown ${queues.webhook.name} job type: mystery_sweep`,
			);
		});
	},
);
