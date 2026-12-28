import { describe, expect, it } from "vitest";

import { billingCurrencies } from "../src/lib/billing-currencies";

describe("billing currency choices", () => {
	it("respects the connected instance's API even with a newer provider", () => {
		expect(billingCurrencies("2026-11-26", ["GHS", "KES"])).toEqual({
			currencies: ["KES", "USD"],
			defaultCurrency: "KES",
		});
	});

	it("keeps catalog currencies available independently of provider coverage", () => {
		const { currencies, defaultCurrency } = billingCurrencies("2026-12-27", [
			"KES",
		]);
		expect(currencies).toEqual(expect.arrayContaining(["JPY", "KWD", "UYW"]));
		expect(defaultCurrency).toBe("KES");
		expect(billingCurrencies("2026-12-27", []).defaultCurrency).toBe("");
		expect(billingCurrencies("unknown", ["KES"])).toEqual({
			currencies: [],
			defaultCurrency: "",
		});
	});
});
