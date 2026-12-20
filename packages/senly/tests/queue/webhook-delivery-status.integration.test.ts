import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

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

import { stripPrefix } from "@/core/db/utils";
import { storedWebhookResponseBody } from "@/core/queue/workers/webhook-request";
import { settleFailedWebhookDeliveryJob } from "@/core/queue/workers/worker.config";
import { webhookEndpointCreateRequestSchema } from "@/core/schemas";
import type { WebhookJobData } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { withEndpointSecret } from "@/test-support/endpoint-secret";
import { INVOICE_PAID_DATA } from "@/test-support/event-data";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)("webhook delivery statuses (Postgres)", () => {
	setDefaultTimeout(60_000);
	let database: TestDatabase;

	beforeAll(async () => {
		database = await createTestDatabase();
	}, 120_000);

	afterAll(async () => {
		await database?.teardown();
	});

	beforeEach(async () => {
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
		return database.internalAdapter.createWebhookDelivery({
			endpoint_id: stripPrefix(endpoint.id),
			event_id: stripPrefix(event.id),
			url: endpoint.url,
			payload: { id: event.id, type: EventsEnum.INVOICE_PAID },
		});
	};

	const setRow = (
		deliveryId: string,
		status: WebHookStatus,
		nextRetryAt: Date | null,
		attempts = 1,
	) =>
		database.pool.query(
			"update webhook_deliveries set status = $2, next_retry_at = $3, attempts = $4 where id = $1",
			[stripPrefix(deliveryId), status, nextRetryAt, attempts],
		);

	const statusOf = async (deliveryId: string) =>
		(
			await database.internalAdapter.findWebhookDeliveryById(
				stripPrefix(deliveryId),
			)
		)?.status;

	const failedJob = (deliveryId: string, attemptsMade: number) =>
		partialFake<Job<WebhookJobData>>({
			attemptsMade,
			data: {
				type: "delivery",
				data: {
					delivery_id: stripPrefix(deliveryId),
					endpoint_id: "unused",
				},
			},
		});

	test("a failed job with attempts left leaves the delivery RETRYING with its next attempt time", async () => {
		const delivery = await seedDelivery();
		await setRow(delivery.id, WebHookStatus.RETRYING, null, 2);

		await settleFailedWebhookDeliveryJob(
			failedJob(delivery.id, 2),
			database.internalAdapter,
			new Error("HTTP 500"),
		);

		const row = await database.internalAdapter.findWebhookDeliveryById(
			stripPrefix(delivery.id),
		);
		expect(row?.status).toBe(WebHookStatus.RETRYING);
		expect(row?.next_retry_at).toBeGreaterThan(Date.now() / 1000);
	});

	test("the reconciler picks up due PENDING and RETRYING deliveries and leaves later retries", async () => {
		const queued = await seedDelivery();
		const due = await seedDelivery();
		const later = await seedDelivery();
		const now = new Date();
		await setRow(
			due.id,
			WebHookStatus.RETRYING,
			new Date(now.getTime() - 60_000),
		);
		await setRow(
			later.id,
			WebHookStatus.RETRYING,
			new Date(now.getTime() + 3_600_000),
		);

		const seeded = new Set([queued.id, due.id, later.id]);
		const found: string[] = [];
		await database.internalAdapter.forEachPendingWebhookDeliveryPage(
			now,
			100,
			async (page) => {
				for (const delivery of page) {
					if (seeded.has(delivery.id)) found.push(delivery.id);
				}
			},
		);

		expect(found.toSorted()).toEqual([queued.id, due.id].toSorted());
	});

	test("replay resets a RETRYING or SUCCEEDED delivery to PENDING and refuses one being sent", async () => {
		const retrying = await seedDelivery();
		const succeeded = await seedDelivery();
		const sending = await seedDelivery();
		await setRow(retrying.id, WebHookStatus.RETRYING, new Date());
		await setRow(succeeded.id, WebHookStatus.SUCCEEDED, null);
		await setRow(sending.id, WebHookStatus.PROCESSING, null);

		for (const delivery of [retrying, succeeded]) {
			const replayed = await database.internalAdapter.retryWebhookDelivery(
				stripPrefix(delivery.id),
			);
			expect(replayed).toMatchObject({
				status: WebHookStatus.PENDING,
				attempts: 0,
			});
		}
		await expect(
			database.internalAdapter.retryWebhookDelivery(stripPrefix(sending.id)),
		).rejects.toMatchObject({ errorCode: "WEBHOOK_DELIVERY_IN_PROGRESS" });
		expect(await statusOf(sending.id)).toBe(WebHookStatus.PROCESSING);
	});

	test("a 10,000-character answer is stored as its first 4,096 characters", async () => {
		const delivery = await seedDelivery();
		await setRow(delivery.id, WebHookStatus.PROCESSING, null);
		const answer = `${"a".repeat(4_096)}${"b".repeat(5_904)}`;

		await database.internalAdapter.updateWebhookDeliveryStatusIfCurrent(
			stripPrefix(delivery.id),
			[WebHookStatus.PROCESSING],
			{
				status: WebHookStatus.SUCCEEDED,
				status_code: 200,
				response_body: storedWebhookResponseBody(answer),
			},
		);

		const row = await database.internalAdapter.findWebhookDeliveryById(
			stripPrefix(delivery.id),
		);
		expect(row?.response_body).toHaveLength(4_096);
		expect(row?.response_body).toBe("a".repeat(4_096));
	});

	test("disabling an endpoint fails its PENDING and RETRYING deliveries", async () => {
		const queued = await seedDelivery();
		const retrying = await seedDelivery();
		await setRow(retrying.id, WebHookStatus.RETRYING, new Date());
		await database.pool.query(
			"update webhook_deliveries set endpoint_id = $2 where id = $1",
			[stripPrefix(retrying.id), stripPrefix(queued.endpoint_id)],
		);

		await database.internalAdapter.failQueuedWebhookDeliveries(
			stripPrefix(queued.endpoint_id),
			"Endpoint disabled",
		);

		expect(await statusOf(queued.id)).toBe(WebHookStatus.FAILED);
		expect(await statusOf(retrying.id)).toBe(WebHookStatus.FAILED);
	});
});
