import { EventsEnum } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { INVOICE_PAID_DATA } from "@/test-support/event-data";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

type EndpointResponse = { id: string; event_shape: string };

describe.skipIf(skip !== null)(
	"webhook endpoint event shape (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const createEndpoint = async (eventShape?: "snapshot" | "thin") => {
			const body = {
				url: `https://hooks.example.com/shape/${crypto.randomUUID()}`,
				enabled_events: [EventsEnum.INVOICE_PAID],
				api_version: "2026-11-26",
				event_shape: eventShape,
			};
			const created = await app.request<EndpointResponse>(
				"POST",
				"/webhook-endpoints",
				body,
			);
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			return created.json;
		};

		const emitInvoicePaid = (objectId: string | undefined) =>
			app.context.internalAdapter.createEvent({
				type: EventsEnum.INVOICE_PAID,
				data: INVOICE_PAID_DATA,
				object_type: objectId ? "invoice" : undefined,
				object_id: objectId,
				api_version: "2026-11-26",
			});

		const payloadsOf = async (endpointId: string) => {
			const { rows } = await app.database.pool.query<{
				payload: { data?: typeof INVOICE_PAID_DATA };
			}>(
				"select payload from webhook_deliveries where endpoint_id = $1 order by created_at",
				[stripPrefix(endpointId)],
			);
			return rows.map((row) => row.payload);
		};

		test("an endpoint created with event_shape thin stores deliveries without data", async () => {
			const endpoint = await createEndpoint("thin");
			expect(endpoint.event_shape).toBe("thin");
			const invoiceId = `in_${crypto.randomUUID()}`;

			await emitInvoicePaid(invoiceId);

			const [payload, ...rest] = await payloadsOf(endpoint.id);
			expect(rest).toHaveLength(0);
			expect(payload).toMatchObject({
				type: EventsEnum.INVOICE_PAID,
				object_type: "invoice",
				object_id: stripPrefix(invoiceId),
			});
			expect(payload).not.toHaveProperty("data");
		}, 60_000);

		test("an endpoint created without event_shape defaults to snapshot and delivers data", async () => {
			const endpoint = await createEndpoint();
			expect(endpoint.event_shape).toBe("snapshot");

			await emitInvoicePaid(`in_${crypto.randomUUID()}`);

			const [payload] = await payloadsOf(endpoint.id);
			expect(payload).toMatchObject({ data: INVOICE_PAID_DATA });
		}, 60_000);

		test("switching an endpoint between snapshot and thin changes the next delivery only", async () => {
			const endpoint = await createEndpoint("snapshot");

			await emitInvoicePaid(`in_${crypto.randomUUID()}`);
			const toThin = await app.request<EndpointResponse>(
				"PUT",
				`/webhook-endpoints/${endpoint.id}`,
				{ event_shape: "thin" },
			);
			expect(toThin.status, JSON.stringify(toThin.json)).toBe(200);
			expect(toThin.json.event_shape).toBe("thin");
			await emitInvoicePaid(`in_${crypto.randomUUID()}`);
			const toSnapshot = await app.request<EndpointResponse>(
				"PUT",
				`/webhook-endpoints/${endpoint.id}`,
				{ event_shape: "snapshot" },
			);
			expect(toSnapshot.status, JSON.stringify(toSnapshot.json)).toBe(200);
			expect(toSnapshot.json.event_shape).toBe("snapshot");
			await emitInvoicePaid(`in_${crypto.randomUUID()}`);

			const payloads = await payloadsOf(endpoint.id);
			expect(payloads).toHaveLength(3);
			expect(payloads.map((payload) => "data" in payload)).toEqual([
				true,
				false,
				true,
			]);
		}, 60_000);

		test("an event without an object id falls back to a full body on a thin endpoint", async () => {
			const endpoint = await createEndpoint("thin");

			await emitInvoicePaid(undefined);

			const [payload] = await payloadsOf(endpoint.id);
			expect(payload).toMatchObject({ data: INVOICE_PAID_DATA });
		}, 60_000);

		test("deleting an endpoint sends webhook_endpoint.deleted with the endpoint marked deleted", async () => {
			const endpoint = await createEndpoint();

			const deleted = await app.request(
				"DELETE",
				`/webhook-endpoints/${endpoint.id}`,
			);
			expect(deleted.status, JSON.stringify(deleted.json)).toBe(200);

			const { rows } = await app.database.pool.query<{
				data: {
					webhook_endpoint: {
						id: string;
						deleted: boolean;
						deleted_at: number | null;
						event_shape: string;
					};
				};
			}>("select data from events where type = $1 and object_id = $2", [
				EventsEnum.WEBHOOK_ENDPOINT_DELETED,
				stripPrefix(endpoint.id),
			]);
			expect(rows).toHaveLength(1);
			expect(rows[0]!.data.webhook_endpoint).toMatchObject({
				id: endpoint.id,
				deleted: true,
				deleted_at: expect.any(Number),
				event_shape: "snapshot",
			});
		}, 60_000);
	},
);
