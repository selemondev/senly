import { describe, expect, it } from "vitest";

import { validateAdjust } from "../src/routes/customers/balance-form";

describe("customer balance adjustments", () => {
	it("grants whole yen and keeps the selected currency", () => {
		expect(
			validateAdjust(
				{
					direction: "grant",
					currency: "JPY",
					amount: "1,500",
					description: "",
				},
				{},
			),
		).toEqual({
			state: "ready",
			input: { amount: 1500, currency: "JPY" },
		});
	});

	it("allows a debit up to the selected currency balance, even when another balance is larger", () => {
		const balances = { KWD: 1501, USD: 100_000 };
		const debit = {
			direction: "debit",
			currency: "KWD",
			amount: "1.501",
			description: "",
		} as const;
		expect(validateAdjust(debit, balances)).toEqual({
			state: "ready",
			input: { amount: -1501, currency: "KWD" },
		});
		expect(validateAdjust({ ...debit, amount: "1.51" }, balances)).toEqual({
			state: "invalid",
			errors: { amount: expect.stringContaining("1.501") },
		});
	});
});
