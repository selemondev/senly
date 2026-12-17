import { describe, expect, test } from "vitest";

import {
	customerCreateSchema,
	customerListSchema,
	customerResponseSchema,
	customerUpdateSchema,
} from "@/core/schemas/versions/2026-11-26/api/customer.schema";

const CUSTOMER_ID = "cus_01923f3a-7c2e-7000-8000-000000000001";
const PAYMENT_METHOD_ID = "pm_01923f3a-7c2e-7000-8000-000000000002";

describe("customer external identity contract", () => {
	test("accepts external identifiers across create, update, and list inputs", () => {
		expect(
			customerCreateSchema.parse({
				email: "customer@example.com",
				first_name: "Ada",
				external_id: "clerk_user_123",
			}).external_id,
		).toBe("clerk_user_123");

		expect(
			customerUpdateSchema.parse({
				external_id: null,
				default_payment_method: PAYMENT_METHOD_ID,
			}),
		).toEqual({
			external_id: null,
			default_payment_method: PAYMENT_METHOD_ID,
		});

		expect(
			customerListSchema.parse({ external_id: "clerk_user_123" }).external_id,
		).toBe("clerk_user_123");
	});

	test("requires soft-delete state in customer responses", () => {
		const response = customerResponseSchema.parse({
			id: CUSTOMER_ID,
			object: "customer",
			phone_number: null,
			first_name: "Ada",
			last_name: null,
			email: "customer@example.com",
			external_id: "clerk_user_123",
			time_zone: null,
			account_reference: null,
			default_payment_method: null,
			balance: 0,
			deleted: false,
			deleted_at: null,
			mode: "test",
			test_clock_id: null,
			metadata: {},
			created_at: 1_700_000_000,
			updated_at: null,
		});

		expect(response.external_id).toBe("clerk_user_123");
		expect(response.deleted_at).toBeNull();
	});
});
