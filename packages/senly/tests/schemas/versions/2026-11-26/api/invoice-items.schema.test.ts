import { describe, expect, test } from "vitest";

import {
	invoiceItemRetrieveSchema,
	invoiceItemsResponseSchema,
} from "@/core/schemas/versions/2026-11-26/api/invoice-items.schema";

const UUID = "01923f3a-7c2e-7000-8000-000000000001";

describe("invoice item response contract", () => {
	test("accepts numeric public IDs and rejects nonnumeric suffixes", () => {
		expect(invoiceItemRetrieveSchema.parse({ id: "il_9000000" }).id).toBe(
			"il_9000000",
		);
		expect(
			invoiceItemRetrieveSchema.safeParse({ id: `il_${UUID}` }).success,
		).toBe(false);
	});

	test("preserves computed discount and tax amounts", () => {
		const response = invoiceItemsResponseSchema.parse({
			id: "il_9000000",
			object: "invoice_item",
			invoice_id: `in_${UUID}`,
			price_id: `price_${UUID}`,
			discount_id: null,
			description: "Seats",
			quantity: 2,
			unit_amount: 500,
			amount: 900,
			discount_amount: 150,
			tax_amount: 50,
			currency: "KES",
			invoice_period_start: null,
			invoice_period_end: null,
			metadata: {},
			created_at: 1_700_000_000,
		});

		expect(response.discount_amount).toBe(150);
		expect(response.tax_amount).toBe(50);
	});
});
