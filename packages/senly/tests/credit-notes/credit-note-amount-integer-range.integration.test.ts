import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type {
	JsonObject,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

describe.skipIf(skip !== null)(
	"credit note amounts above the 32-bit range (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T extends { id: string }>(
			path: string,
			body: JsonObject,
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		test("a REDUCE_AMOUNT_DUE credit note of 3,000,000,000 on an open 4,000,000,000 invoice gets a client error or a stored credit, never a server error", async () => {
			const customer = await created<{ id: string }>("/customers", {
				email: `cn-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Otieno",
				phone_number: "+254712000888",
			});
			const invoice = await created<{ id: string }>("/invoices", {
				customer_id: customer.id,
				currency: "KES",
				collection_method: "SEND_INVOICE",
				days_until_due: 7,
			});
			await created("/invoice_line_items", {
				invoice_id: invoice.id,
				description: "Fleet lease",
				quantity: 2,
				unit_amount: 2_000_000_000,
				currency: "KES",
			});
			const finalized = await created<{ id: string; amount_due: number }>(
				`/invoices/${invoice.id}/finalize`,
				{},
			);
			expect(finalized.amount_due).toBe(4_000_000_000);

			const credit = await app.request<{ error?: { code: string } }>(
				"POST",
				"/credit_notes",
				{
					invoice_id: invoice.id,
					amount: 3_000_000_000,
					outcome: "REDUCE_AMOUNT_DUE",
				},
			);

			expect(
				credit.status,
				`${credit.status} ${JSON.stringify(credit.json)}`,
			).toBeLessThan(500);
		}, 120_000);
	},
);
