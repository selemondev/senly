import { describe, expect, test } from "vitest";

import { productCreateRequestSchema } from "@/core/schemas/versions/2026-08-27/api/index";

describe("productCreateRequestSchema tax", () => {
	test("accepts a whole-number VAT rate", () => {
		expect(
			productCreateRequestSchema.safeParse({ name: "Plan", tax: 16 }).success,
		).toBe(true);
	});

	test("rejects a fractional rate the integer column cannot store", () => {
		const result = productCreateRequestSchema.safeParse({
			name: "Plan",
			tax: 16.5,
		});
		expect(result.success).toBe(false);
		expect(result.error?.issues[0]?.path).toEqual(["tax"]);
	});

	test("accepts a zero rate", () => {
		expect(
			productCreateRequestSchema.safeParse({ name: "Plan", tax: 0 }).success,
		).toBe(true);
	});

	test("rejects negative rates and rates above 100", () => {
		for (const tax of [-16, 101]) {
			expect(
				productCreateRequestSchema.safeParse({ name: "Plan", tax }).success,
			).toBe(false);
		}
	});
});
