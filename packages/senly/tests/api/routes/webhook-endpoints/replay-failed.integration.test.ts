import { setDefaultTimeout } from "bun:test";

import {
	EventsEnum,
	WebHookStatus,
	WebhookEndpointDisabledReason,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { webhookEndpointCreateRequestSchema } from "@/core/schemas";
import { tunnelEventsToken } from "@/core/security";
import { withEndpointSecret } from "@/test-support/endpoint-secret";
import { INVOICE_PAID_DATA } from "@/test-support/event-data";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	BASE_URL,
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

type Replayed = {
	object: string;
	endpoint_id: string;
	queued: number;
};

describe.skipIf(skip !== null)(
	"replay of every failed webhook delivery of an endpoint (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(120_000);
		let app: TestClockApp;
		let urlSeq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const replayFailed = async (
			endpointId: string,
			idempotencyKey?: string,
		) => {
			const headers = new Headers({
				authorization: `Bearer ${tunnelEventsToken(app.context.secret)}`,
			});
			if (idempotencyKey) headers.set("idempotency-key", idempotencyKey);
			const response = await app.senly.handler(
				new Request(
					`${BASE_URL}/api/billing/webhook-endpoints/${endpointId}/replay_failed`,
					{
						method: "POST",
						headers,
					},
				),
			);
			const text = await response.text();
			return {
				status: response.status,
				// SAFETY: callers name the response shape of the route they call.
				json: (text ? JSON.parse(text) : null) as Replayed,
			};
		};

		const seedEndpoint = async () => {
			urlSeq += 1;
			return app.context.internalAdapter.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: `https://example.com/replay-failed-${crypto.randomUUID()}-${urlSeq}`,
						enabled_events: [EventsEnum.INVOICE_PAID],
						api_version: "2026-11-26",
					}),
					app.context.secret,
				),
			);
		};

		const seedFailed = async (
			endpoint: { id: string; url: string },
			count: number,
		) => {
			const event = await app.context.internalAdapter.createEvent({
				type: EventsEnum.INVOICE_PAID,
				data: INVOICE_PAID_DATA,
				object_type: "invoice",
				object_id: `in_${crypto.randomUUID()}`,
				api_version: "2026-11-26",
			});
			const ids: string[] = [];
			for (let index = 0; index < count; index++) {
				const delivery =
					await app.context.internalAdapter.createWebhookDelivery({
						endpoint_id: stripPrefix(endpoint.id),
						event_id: stripPrefix(event.id),
						url: endpoint.url,
						payload: { id: event.id, type: EventsEnum.INVOICE_PAID },
					});
				await app.context.internalAdapter.updateWebhookDeliveryStatusIfCurrent(
					stripPrefix(delivery.id),
					[WebHookStatus.PENDING],
					{ status: WebHookStatus.FAILED, attempts: 9 },
				);
				ids.push(delivery.id);
			}
			return ids;
		};

		const statusOf = async (id: string) =>
			(await app.context.internalAdapter.findWebhookDeliveryById(
				stripPrefix(id),
			))!;

		test("queues all 250 failed deliveries at attempt 1 and leaves other endpoints alone", async () => {
			const endpoint = await seedEndpoint();
			const other = await seedEndpoint();
			const ids = await seedFailed(endpoint, 250);
			const [untouched] = await seedFailed(other, 1);

			const queues = await app.senly.$queues;
			if (!queues) throw new Error("The instance runs no queues");
			await queues.webhook.pause();
			try {
				const result = await replayFailed(endpoint.id);

				expect(result.status).toBe(200);
				expect(result.json).toEqual({
					object: "webhook_delivery_replay",
					endpoint_id: endpoint.id,
					queued: 250,
				});
				const rows = await Promise.all(ids.map(statusOf));
				expect(rows.every((row) => row.status === WebHookStatus.PENDING)).toBe(
					true,
				);
				expect(rows.every((row) => row.attempts === 0)).toBe(true);
				expect((await statusOf(untouched!)).status).toBe(WebHookStatus.FAILED);
			} finally {
				await queues.webhook.resume();
			}
		});

		test("a repeat with the same idempotency key queues nothing twice", async () => {
			const endpoint = await seedEndpoint();
			const ids = await seedFailed(endpoint, 3);
			const key = crypto.randomUUID();

			const first = await replayFailed(endpoint.id, key);
			expect(first.json.queued).toBe(3);
			await app.context.internalAdapter.updateWebhookDeliveryStatusIfCurrent(
				stripPrefix(ids[0]!),
				[WebHookStatus.PENDING],
				{ status: WebHookStatus.FAILED },
			);
			const repeat = await replayFailed(endpoint.id, key);

			expect(repeat.status).toBe(200);
			expect(repeat.json).toEqual(first.json);
			expect((await statusOf(ids[0]!)).status).toBe(WebHookStatus.FAILED);
		});

		test("a disabled endpoint is refused with WEBHOOK_ENDPOINT_DISABLED", async () => {
			const endpoint = await seedEndpoint();
			const [id] = await seedFailed(endpoint, 1);
			await app.context.internalAdapter.disableWebhookEndpointIfActive(
				stripPrefix(endpoint.id),
				WebhookEndpointDisabledReason.MANUAL,
				new Date(),
			);

			const result = await replayFailed(endpoint.id);

			expect(result.status).toBe(409);
			expect(result.json).toMatchObject({
				error: { code: "WEBHOOK_ENDPOINT_DISABLED" },
			});
			expect((await statusOf(id!)).status).toBe(WebHookStatus.FAILED);
		});
	},
);
