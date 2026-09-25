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

	test("rejects zero and negative rates", () => {
		for (const tax of [0, -16]) {
			expect(
				productCreateRequestSchema.safeParse({ name: "Plan", tax }).success,
			).toBe(false);
		}
	});
});
