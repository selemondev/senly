import { EventsEnum } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { eventDataSchemaByType, webhookEventSchemaFor } from "@/core/schemas";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
	WEBHOOK_URL,
} from "@/test-support/test-clock-harness";

describe.skipIf(testClockUnavailable() !== null)(
	"delivered webhook bodies match the published webhook event schemas (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
			const endpoint = await app.request("POST", "/webhook-endpoints", {
				url: WEBHOOK_URL,
				enabled_events: [EventsEnum.CUSTOMER_CREATED, EventsEnum.INVOICE_PAID],
				api_version: DEFAULT_VERSION,
			});
			expect(endpoint.status, JSON.stringify(endpoint.json)).toBe(201);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		test("customer.created and a capped invoice.paid parse with their schemas", async () => {
			const customer = await app.request<{ id: string }>("POST", "/customers", {
				email: `drift-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Akinyi",
				phone_number: "+254708600001",
			});
			expect(customer.status, JSON.stringify(customer.json)).toBe(201);

			const topUp = await app.request(
				"POST",
				`/customers/${customer.json.id}/balance_transactions`,
				{ amount: 10_000, currency: "KES" },
			);
			expect(topUp.status, JSON.stringify(topUp.json)).toBe(201);

			const invoice = await app.request<{ status: string }>(
				"POST",
				"/invoices",
				{
					customer_id: customer.json.id,
					currency: "KES",
					collection_method: "SEND_INVOICE",
					days_until_due: 7,
					finalize: true,
					lines: Array.from({ length: 11 }, (_, index) => ({
						unit_amount: 100,
						description: `Line ${index + 1}`,
					})),
				},
			);
			expect(invoice.status, JSON.stringify(invoice.json)).toBe(201);
			expect(invoice.json.status).toBe("PAID");

			const hits = await app.waitFor(
				async () => app.webhooks(),
				(current) =>
					current.some((hit) => hit.type === EventsEnum.CUSTOMER_CREATED) &&
					current.some((hit) => hit.type === EventsEnum.INVOICE_PAID),
			);
			const bodyOf = (type: EventsEnum) =>
				hits.find((hit) => hit.type === type)?.body;

			const customerEvent = webhookEventSchemaFor(
				EventsEnum.CUSTOMER_CREATED,
				eventDataSchemaByType[EventsEnum.CUSTOMER_CREATED],
			).safeParse(bodyOf(EventsEnum.CUSTOMER_CREATED));
			expect(customerEvent.error).toBeUndefined();

			const invoiceEvent = webhookEventSchemaFor(
				EventsEnum.INVOICE_PAID,
				eventDataSchemaByType[EventsEnum.INVOICE_PAID],
			).safeParse(bodyOf(EventsEnum.INVOICE_PAID));
			expect(invoiceEvent.error).toBeUndefined();
			expect(invoiceEvent.data).toMatchObject({
				data: { invoice: { has_more_lines: true } },
			});
		}, 120_000);
	},
);
