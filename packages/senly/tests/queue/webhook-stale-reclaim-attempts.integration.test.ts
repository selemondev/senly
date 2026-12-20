import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { EventsEnum, WebHookStatus } from "@senly/shared";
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
import { createQueues } from "@/core/queue/queues/queue.config";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import {
	createWorkers,
	reconcileWebhookDeliveries,
} from "@/core/queue/workers/worker.config";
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
	"webhook delivery reclaimed after a worker crash (real BullMQ + Postgres)",
	() => {
		setDefaultTimeout(60_000);
		let database: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let workers: WorkerInstances;

		beforeAll(async () => {
			database = await createTestDatabase();
			redis = await createTestRedis();
			const prefix = `test-webhook-reclaim-${randomUUID().slice(0, 8)}`;
			queues = createQueues({ connection: redis.connection, prefix });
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
		});

		test("a delivery stuck PROCESSING on its 8th attempt gets one more attempt after reclaim and ends FAILED at attempt 9", async () => {
			const endpoint = await database.internalAdapter.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: `https://${randomUUID()}.invalid/hooks`,
						enabled_events: [EventsEnum.INVOICE_PAID],
						api_version: DEFAULT_VERSION,
					}),
				),
			);
			await database.internalAdapter.createEvent({
				type: EventsEnum.INVOICE_PAID,
				data: INVOICE_PAID_DATA,
				object_type: "invoice",
				object_id: `in_${randomUUID()}`,
				api_version: DEFAULT_VERSION,
			});
			const { rows } = await database.pool.query<{ id: string }>(
				`update webhook_deliveries
				    set status = 'PROCESSING', attempts = $2,
				        updated_at = now() - interval '11 minutes'
				  where endpoint_id = $1
				  returning id::text as id`,
				[stripPrefix(endpoint.id), MAX_WEBHOOK_ATTEMPTS - 1],
			);
			const deliveryId = rows[0]!.id;

			await reconcileWebhookDeliveries(database.internalAdapter, queues);

			let row =
				await database.internalAdapter.findWebhookDeliveryById(deliveryId);
			for (let poll = 0; poll < 200; poll++) {
				row =
					await database.internalAdapter.findWebhookDeliveryById(deliveryId);
				if (
					row &&
					row.status !== WebHookStatus.PENDING &&
					row.status !== WebHookStatus.PROCESSING
				)
					break;
				await delay(50);
			}

			expect(row).toMatchObject({
				status: WebHookStatus.FAILED,
				attempts: MAX_WEBHOOK_ATTEMPTS,
			});
		});

		test("a delivery stuck PROCESSING on its last attempt ends FAILED at attempt 9 and is not sent again", async () => {
			const endpoint = await database.internalAdapter.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: `https://${randomUUID()}.invalid/hooks`,
						enabled_events: [EventsEnum.INVOICE_PAID],
						api_version: DEFAULT_VERSION,
					}),
				),
			);
			await database.internalAdapter.createEvent({
				type: EventsEnum.INVOICE_PAID,
				data: INVOICE_PAID_DATA,
				object_type: "invoice",
				object_id: `in_${randomUUID()}`,
				api_version: DEFAULT_VERSION,
			});
			const { rows } = await database.pool.query<{ id: string }>(
				`update webhook_deliveries
				    set status = 'PROCESSING', attempts = $2,
				        updated_at = now() - interval '11 minutes'
				  where endpoint_id = $1
				  returning id::text as id`,
				[stripPrefix(endpoint.id), MAX_WEBHOOK_ATTEMPTS],
			);
			const deliveryId = rows[0]!.id;

			await reconcileWebhookDeliveries(database.internalAdapter, queues);
			await delay(2_000);

			const row =
				await database.internalAdapter.findWebhookDeliveryById(deliveryId);
			expect(row).toMatchObject({
				status: WebHookStatus.FAILED,
				attempts: MAX_WEBHOOK_ATTEMPTS,
				error:
					"The worker stopped during the last attempt before its result was saved",
			});
			expect(await queues.webhook.getJob(`wh-${row?.id}`)).toBeUndefined();
		});
	},
);
