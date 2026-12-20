import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { EventsEnum, WebHookStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { resolveRetentionOptions, runRetentionPurge } from "@/core/retention";
import {
	type JsonValue,
	webhookEndpointCreateRequestSchema,
} from "@/core/schemas";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { withEndpointSecret } from "@/test-support/endpoint-secret";
import { INVOICE_PAID_DATA } from "@/test-support/event-data";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-11-11T12:00:00.000Z");
const retention = resolveRetentionOptions(undefined);

describe.skipIf(skip !== null)(
	"webhook retention purge (real PostgreSQL)",
	() => {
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

		const purge = () =>
			runRetentionPurge(
				{ internalAdapter: database.internalAdapter },
				{ now: NOW, retention, batchSize: 100, maxBatches: 5 },
			);

		const seed = async (options: {
			status: WebHookStatus;
			ageDays: number;
		}) => {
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
				payload: {
					id: event.id,
					object: "event",
					type: EventsEnum.INVOICE_PAID,
					object_type: "invoice",
					object_id: "in_1",
					api_version: DEFAULT_VERSION,
					request_id: "req_1",
					timestamp: 1_700_000_000,
					created_at: 1_700_000_000,
					data: { invoice: { customer_email: "wanjiru@example.com" } },
					last_delivery_status: "FAILED",
				},
			});
			const createdAt = new Date(NOW.getTime() - options.ageDays * DAY_MS);
			await database.pool.query(
				"update webhook_deliveries set status = $2, response_body = 'secret reply', created_at = $3 where id = $1",
				[stripPrefix(delivery.id), options.status, createdAt],
			);
			await database.pool.query(
				"update events set created_at = $2 where id = $1",
				[stripPrefix(event.id), createdAt],
			);
			return {
				deliveryId: stripPrefix(delivery.id),
				eventId: stripPrefix(event.id),
			};
		};

		const deliveryRow = async (id: string) =>
			(
				await database.pool.query<{
					payload: Record<string, JsonValue>;
					response_body: string | null;
					payload_redacted_at: Date | null;
				}>(
					"select payload, response_body, payload_redacted_at from webhook_deliveries where id = $1",
					[id],
				)
			).rows[0];

		const eventRow = async (id: string) =>
			(
				await database.pool.query<{
					data: Record<string, JsonValue>;
					data_redacted_at: Date | null;
				}>("select data, data_redacted_at from events where id = $1", [id])
			).rows[0]!;

		test("a finished delivery older than 30 days keeps only its envelope and loses its response body, and its event data becomes {}", async () => {
			const old = await seed({ status: WebHookStatus.SUCCEEDED, ageDays: 31 });

			await purge();

			const delivery = await deliveryRow(old.deliveryId);
			expect(Object.keys(delivery!.payload).sort()).toEqual(
				[
					"api_version",
					"created_at",
					"id",
					"object",
					"object_id",
					"object_type",
					"request_id",
					"timestamp",
					"type",
				].sort(),
			);
			expect(delivery!.response_body).toBeNull();
			expect(delivery!.payload_redacted_at).not.toBeNull();
			expect(await eventRow(old.eventId)).toMatchObject({ data: {} });
			expect((await eventRow(old.eventId)).data_redacted_at).not.toBeNull();
		});

		test("a delivery or event younger than 30 days keeps its payload and data", async () => {
			const recent = await seed({
				status: WebHookStatus.SUCCEEDED,
				ageDays: 29,
			});

			await purge();

			const delivery = await deliveryRow(recent.deliveryId);
			expect(delivery!.payload).toHaveProperty("data");
			expect(delivery!.response_body).toBe("secret reply");
			expect(delivery!.payload_redacted_at).toBeNull();
			expect((await eventRow(recent.eventId)).data).not.toEqual({});
		});

		test.each([
			WebHookStatus.PENDING,
			WebHookStatus.RETRYING,
			WebHookStatus.PROCESSING,
		])("a %s delivery keeps its payload however old it is", async (status) => {
			const unfinished = await seed({ status, ageDays: 60 });

			await purge();

			const delivery = await deliveryRow(unfinished.deliveryId);
			expect(delivery!.payload).toHaveProperty("data");
			expect(delivery!.payload_redacted_at).toBeNull();
		});

		test("a finished delivery row is deleted after 90 days and kept at 89", async () => {
			const expired = await seed({ status: WebHookStatus.FAILED, ageDays: 91 });
			const kept = await seed({ status: WebHookStatus.FAILED, ageDays: 89 });
			const unfinished = await seed({
				status: WebHookStatus.RETRYING,
				ageDays: 120,
			});

			const counts = await purge();

			expect(await deliveryRow(expired.deliveryId)).toBeUndefined();
			expect(await deliveryRow(kept.deliveryId)).toBeDefined();
			expect(await deliveryRow(unfinished.deliveryId)).toBeDefined();
			expect(counts.webhook_deliveries).toBe(1);
		});

		test("a second run changes nothing", async () => {
			await seed({ status: WebHookStatus.SUCCEEDED, ageDays: 40 });
			await seed({ status: WebHookStatus.FAILED, ageDays: 100 });
			const first = await purge();
			const snapshot = await database.pool.query(
				"select d.id, d.payload, d.payload_redacted_at, e.data, e.data_redacted_at from webhook_deliveries d full join events e on e.id = d.event_id order by d.id nulls last, e.id",
			);

			const second = await purge();

			expect(first.webhook_delivery_payloads).toBe(2);
			expect(first.webhook_deliveries).toBe(1);
			expect(second).toMatchObject({
				webhook_delivery_payloads: 0,
				event_data: 0,
				webhook_deliveries: 0,
			});
			expect(
				(
					await database.pool.query(
						"select d.id, d.payload, d.payload_redacted_at, e.data, e.data_redacted_at from webhook_deliveries d full join events e on e.id = d.event_id order by d.id nulls last, e.id",
					)
				).rows,
			).toEqual(snapshot.rows);
		});

		test("a custom payload window moves the redaction cut-off", async () => {
			const old = await seed({ status: WebHookStatus.SUCCEEDED, ageDays: 8 });

			await runRetentionPurge(
				{ internalAdapter: database.internalAdapter },
				{
					now: NOW,
					retention: resolveRetentionOptions({ webhookPayloadDays: 7 }),
					batchSize: 100,
					maxBatches: 5,
				},
			);

			expect(
				(await deliveryRow(old.deliveryId))!.payload_redacted_at,
			).not.toBeNull();
		});

		test.each([0, 1.5, -3])("webhookPayloadDays %s is refused", (days) => {
			expect(() =>
				resolveRetentionOptions({ webhookPayloadDays: days }),
			).toThrow("retention.webhookPayloadDays");
		});
	},
);
