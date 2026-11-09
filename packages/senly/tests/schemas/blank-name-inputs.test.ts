import { describe, expect, test } from "vitest";

import { customerCreateSchema } from "@/core/schemas/versions/2026-08-27/api/customer.schema";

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
