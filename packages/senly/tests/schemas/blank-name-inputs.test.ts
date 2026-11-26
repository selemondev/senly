import { describe, expect, test } from "vitest";

import {
	customerCreateSchema,
	customerUpdateSchema,
} from "@/core/schemas/versions/2026-11-26/api/customer.schema";

describe("customer create first_name", () => {
	test("a first_name of three spaces is rejected like an empty first_name", () => {
		const base = { email: "wanjiku@example.com" };

		expect(
			customerCreateSchema.safeParse({ ...base, first_name: "" }).success,
		).toBe(false);
		expect(
			customerCreateSchema.safeParse({ ...base, first_name: "A" }).success,
		).toBe(true);
		expect(
			customerCreateSchema.safeParse({ ...base, first_name: "   " }).success,
		).toBe(false);
	});
});
describe("customer update first_name", () => {
	test("a first_name of three spaces is rejected and a padded name is trimmed", () => {
		const blank = customerUpdateSchema.safeParse({ first_name: "   " });
		const padded = customerUpdateSchema.safeParse({ first_name: "  Wanjiku " });

		expect({
			blank: blank.success,
			padded: padded.success ? padded.data.first_name : null,
		}).toEqual({ blank: false, padded: "Wanjiku" });
	});
});
