import { describe, expect, test } from "vitest";

import {
	checkoutSessionLineItemListRequestSchema,
	checkoutSessionLineItemListResponseSchema,
} from "@/core/schemas/versions/2026-11-26/api/checkout-session-line-items.schema";

const UUID = "01923f3a-7c2e-7000-8000-000000000001";

describe("checkout session line-item list contract", () => {
	test("coerces numeric cursors without accepting checkout-session IDs", () => {
		expect(
			checkoutSessionLineItemListRequestSchema.parse({
				starting_after: "42",
			}).starting_after,
		).toBe(42);

		expect(
			checkoutSessionLineItemListRequestSchema.safeParse({
				starting_after: `cs_${UUID}`,
			}).success,
		).toBe(false);
	});

	test("includes pagination and session identity in list responses", () => {
		const response = checkoutSessionLineItemListResponseSchema.parse({
			object: "list",
			data: [
				{
					id: 42,
					object: "checkout_session_line_item",
					session_id: `cs_${UUID}`,
					price_id: `price_${UUID}`,
					quantity: 2,
					created_at: 1_700_000_000,
				},
			],
			session_id: `cs_${UUID}`,
			has_more: false,
			url: "/v1/checkout_sessions_line_items",
		});

		expect(response.data[0]?.id).toBe(42);
		expect(response.has_more).toBe(false);
	});
});
