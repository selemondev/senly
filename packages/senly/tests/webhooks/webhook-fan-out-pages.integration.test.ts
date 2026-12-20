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
	"webhook fan-out and reconcile across several pages of 100 (real BullMQ + Postgres)",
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
				prefix: `test-webhook-pages-${randomUUID().slice(0, 8)}`,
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

		test("an invoice.paid event creates one delivery for each of 250 subscribed endpoints", async () => {
			const endpoints = [];
			for (let index = 0; index < 250; index++) {
				endpoints.push(await createEndpoint());
			}

			const event = await createInvoicePaidEvent();

			const deliveries =
				await database.internalAdapter.findWebhookDeliveriesByEvent(
					stripPrefix(event.id),
				);
			expect(deliveries).toHaveLength(250);
			expect(
				new Set(deliveries.map((delivery) => delivery.endpoint_id)).size,
			).toBe(250);
		});

		test("enqueueing that event queues a job for every one of its 250 deliveries", async () => {
			for (let index = 0; index < 250; index++) await createEndpoint();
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
				unqueued: states.filter((state) => state === "unknown").length,
			}).toEqual({ deliveries: 250, unqueued: 0 });
		});

		test("one reconcile sweep re-enqueues 250 pending deliveries that have no job", async () => {
			await createEndpoint();
			const lost: string[] = [];
			for (let index = 0; index < 250; index++) {
				const event = await createInvoicePaidEvent();
				const [delivery] =
					await database.internalAdapter.findWebhookDeliveriesByEvent(
						stripPrefix(event.id),
					);
				if (!delivery) throw new Error("fan-out created no delivery");
				lost.push(delivery.id);
			}

			await reconcileWebhookDeliveries(database.internalAdapter, queues);

			const states = await Promise.all(
				lost.map((id) => queues.webhook.getJobState(`wh-${id}`)),
			);
			expect(states.filter((state) => state === "unknown")).toHaveLength(0);
		});
	},
);
