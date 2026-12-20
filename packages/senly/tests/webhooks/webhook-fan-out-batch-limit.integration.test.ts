import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { EventsEnum } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { enqueueWebhookDeliveriesForEvent } from "@/core/api/utils/dispatch-webhooks";
import { stripPrefix } from "@/core/db/utils";
import {
	enqueueWebhookDelivery,
	webhookDeliveryJobData,
} from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import { reconcileWebhookDeliveries } from "@/core/queue/workers/worker.config";
import { webhookEndpointCreateRequestSchema } from "@/core/schemas";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { withEndpointSecret } from "@/test-support/endpoint-secret";
import { INVOICE_PAID_DATA } from "@/test-support/event-data";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"webhook fan-out and reconcile batch limits (real BullMQ + Postgres)",
	() => {
		setDefaultTimeout(120_000);
		let database: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;

		beforeAll(async () => {
			database = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-webhook-batch-${randomUUID().slice(0, 8)}`,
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
			await database.reset();
			await queues.webhook.obliterate({ force: true });
		});

		const createEndpoint = () =>
			database.internalAdapter.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: `https://hooks.example.com/${randomUUID()}`,
						enabled_events: [EventsEnum.INVOICE_PAID],
						api_version: DEFAULT_VERSION,
					}),
				),
			);

		const createInvoicePaidEvent = () =>
			database.internalAdapter.createEvent({
				type: EventsEnum.INVOICE_PAID,
				data: INVOICE_PAID_DATA,
				object_type: "invoice",
				object_id: `in_${randomUUID()}`,
				api_version: DEFAULT_VERSION,
			});

		test("a delivery insert failure rolls back the standalone event", async () => {
			await createEndpoint();
			await database.pool.query(
				"alter table webhook_deliveries add constraint simulate_failure check (false) not valid",
			);
			try {
				await expect(createInvoicePaidEvent()).rejects.toThrow();
				expect(
					(
						await database.pool.query(
							"select id from events where type = 'invoice.paid'",
						)
					).rows,
				).toEqual([]);
			} finally {
				await database.pool.query(
					"alter table webhook_deliveries drop constraint simulate_failure",
				);
			}
			const event = await createInvoicePaidEvent();
			expect(
				await database.internalAdapter.findWebhookDeliveriesByEvent(
					stripPrefix(event.id),
				),
			).toHaveLength(1);
		});

		test("an invoice.paid event creates one delivery for each of 101 subscribed endpoints", async () => {
			for (let index = 0; index < 101; index++) await createEndpoint();

			const event = await createInvoicePaidEvent();

			const { rows } = await database.pool.query<{ count: string }>(
				"select count(*)::text as count from webhook_deliveries where event_id = $1",
				[stripPrefix(event.id)],
			);
			expect(Number(rows[0]?.count)).toBe(101);
		});

		test("enqueueing an event's deliveries queues a job for each of 101 deliveries", async () => {
			for (let index = 0; index < 101; index++) await createEndpoint();
			const event = await createInvoicePaidEvent();

			await enqueueWebhookDeliveriesForEvent(event, {
				internalAdapter: database.internalAdapter,
				internalQueues: queues,
			});

			const deliveries =
				await database.internalAdapter.findWebhookDeliveriesByEvent(
					stripPrefix(event.id),
				);
			const states = await Promise.all(
				deliveries.map((delivery) =>
					queues.webhook.getJobState(`wh-${delivery.id}`),
				),
			);
			expect({
				deliveries: deliveries.length,
				queued: states.filter((state) => state !== "unknown").length,
			}).toEqual({ deliveries: 101, queued: 101 });
		});

		test("the reconcile sweep re-enqueues a lost delivery while 100 other pending deliveries wait in the queue", async () => {
			await createEndpoint();
			for (let index = 0; index < 100; index++) {
				const event = await createInvoicePaidEvent();
				const [delivery] =
					await database.internalAdapter.findWebhookDeliveriesByEvent(
						stripPrefix(event.id),
					);
				if (!delivery) throw new Error("fan-out created no delivery");
				await enqueueWebhookDelivery(queues, webhookDeliveryJobData(delivery));
			}
			const lostEvent = await createInvoicePaidEvent();
			const [lost] =
				await database.internalAdapter.findWebhookDeliveriesByEvent(
					stripPrefix(lostEvent.id),
				);
			if (!lost) throw new Error("fan-out created no delivery");

			for (let run = 0; run < 3; run++) {
				await reconcileWebhookDeliveries(database.internalAdapter, queues);
			}

			expect(await queues.webhook.getJobState(`wh-${lost.id}`)).not.toBe(
				"unknown",
			);
		});
	},
);
