import { describe, expect, it } from "vitest";

import { ledgerBalanceRequestSchema } from "@/core/schemas";

describe("ledgerBalanceRequestSchema", () => {
	it("refuses a range that ends before it starts", () => {
		const result = ledgerBalanceRequestSchema.safeParse({
			created_gte: 200,
			created_lt: 100,
		});

		expect(result.success).toBe(false);
		expect(result.error?.issues[0]?.path).toEqual(["created_gte"]);
	});

	it("accepts a missing range", () => {
		expect(ledgerBalanceRequestSchema.safeParse({}).success).toBe(true);
	});
});
