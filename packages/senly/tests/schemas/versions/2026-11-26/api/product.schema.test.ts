import { describe, expect, test } from "vitest";

import { productCreateRequestSchema } from "@/core/schemas/versions/2026-11-26/api/index";

describe("productCreateRequestSchema tax", () => {
	test("accepts a whole-number VAT rate", () => {
		expect(
			productCreateRequestSchema.safeParse({ name: "Plan", tax: 16 }).success,
		).toBe(true);
	});

	test("accepts a fractional rate with up to two decimals", () => {
		for (const tax of [7.5, 16.5, 7.55, 0.01, 100]) {
			expect(
				productCreateRequestSchema.safeParse({ name: "Plan", tax }).success,
			).toBe(true);
		}
	});

	test("rejects a rate with more than two decimals", () => {
		const result = productCreateRequestSchema.safeParse({
			name: "Plan",
			tax: 7.555,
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
