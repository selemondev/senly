import { describe, expect, it } from "vitest";

import {
	thresholdCurrency,
	thresholdVerdict,
} from "../src/routes/subscriptions/threshold-form";

describe("subscription billing thresholds", () => {
	it("requires a known plan currency", () => {
		expect(thresholdCurrency(undefined)).toBeNull();
		expect(thresholdCurrency("ZZZ")).toBeNull();
		expect(thresholdCurrency("kwd")).toBe("KWD");
	});

	it("treats a blank amount as removal and rejects zero", () => {
		expect(thresholdVerdict(" ", "USD")).toEqual({
			state: "ready",
			amountGte: null,
		});
		expect(thresholdVerdict("0", "USD")).toEqual({
			state: "invalid",
			errors: "Enter an amount from 0.01 to 21,474,836.47, such as 1,000.00.",
		});
	});

	it("saves yen thresholds in whole units and rejects a fraction", () => {
		expect(thresholdVerdict("1,000", "JPY")).toEqual({
			state: "ready",
			amountGte: 1000,
		});
		expect(thresholdVerdict("1.05", "JPY")).toEqual({
			state: "invalid",
			errors: "Enter an amount from 1 to 2,147,483,647, such as 1,000.",
		});
	});

	it("limits dinar thresholds to the largest storable amount", () => {
		expect(thresholdVerdict("2,147,483.647", "KWD")).toEqual({
			state: "ready",
			amountGte: 2_147_483_647,
		});
		expect(thresholdVerdict("2,147,483.648", "KWD")).toEqual({
			state: "invalid",
			errors: "Enter an amount from 0.001 to 2,147,483.647, such as 1,000.000.",
		});
	});
});
