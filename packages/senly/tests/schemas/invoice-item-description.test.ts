import { describe, expect, it } from "vitest";

import {
	invoiceItemCreateSchema,
	invoiceItemUpdateSchema,
} from "@/core/schemas";

describe("the reserved Rounding line description", () => {
	it("is refused when a merchant creates or renames a line", () => {
		const created = invoiceItemCreateSchema.safeParse({
			invoice_id: "in_1",
			description: "Rounding",
			unit_amount: 500_000,
		});
		const renamed = invoiceItemUpdateSchema.safeParse({
			description: "Rounding",
		});

		expect(created.success).toBe(false);
		expect(created.error?.issues.map((issue) => issue.path)).toContainEqual([
			"description",
		]);
		expect(renamed.success).toBe(false);
		expect(renamed.error?.issues[0]?.message).toContain("reserved");
	});
});
