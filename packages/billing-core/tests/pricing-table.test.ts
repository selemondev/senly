import { describe, expect, it } from "vitest";

import {
	hasYearlyPricing,
	planPrice,
	type PricingPlan,
	pricingColumns,
	showsPricePeriod,
} from "../src/pricing-table";

const plan = (price: PricingPlan["price"]): PricingPlan => ({
	id: "pro",
	name: "Pro",
	price,
	features: [],
});

describe("pricingColumns", () => {
	it("clamps between one and three, except four plans which fill two or four columns", () => {
		expect(pricingColumns(0)).toBe(1);
		expect(pricingColumns(2)).toBe(2);
		expect(pricingColumns(4)).toBe(4);
		expect(pricingColumns(5)).toBe(3);
	});
});

describe("hasYearlyPricing", () => {
	it("is true when any plan has a yearly price, including zero", () => {
		expect(hasYearlyPricing([plan({ monthly: 10 })])).toBe(false);
		expect(hasYearlyPricing([plan({ monthly: 0, yearly: 0 })])).toBe(true);
	});
});

describe("planPrice", () => {
	it("rolls numeric prices and picks the yearly amount for the yearly interval", () => {
		expect(planPrice(plan({ monthly: 10, yearly: 100 }), "yearly")).toEqual({
			kind: "number",
			value: 100,
			yearly: true,
			hasYearly: true,
		});
		expect(planPrice(plan({ monthly: 10, yearly: 100 }), "monthly")).toEqual({
			kind: "number",
			value: 10,
			yearly: false,
			hasYearly: true,
		});
	});

	it("falls back to monthly when the plan has no yearly price", () => {
		expect(planPrice(plan({ monthly: 10 }), "yearly")).toEqual({
			kind: "number",
			value: 10,
			yearly: false,
			hasYearly: false,
		});
	});

	it("renders static lines when either price is not a number", () => {
		expect(
			planPrice(plan({ monthly: 10, yearly: "Custom" }), "yearly"),
		).toEqual({
			kind: "node",
			monthly: 10,
			yearlyAmount: "Custom",
			yearly: true,
		});
	});
});

describe("showsPricePeriod", () => {
	it("shows the period for numbers, including zero, and hides it for text", () => {
		expect(showsPricePeriod(29)).toBe(true);
		expect(showsPricePeriod(0)).toBe(true);
		expect(showsPricePeriod("Custom")).toBe(false);
	});
});
