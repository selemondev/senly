import { describe, expect, it } from "vitest";

import {
	breakdownRow,
	breakdownTotals,
	type UsageBreakdownItem,
	usageBreakdownFormats,
} from "../src/usage-breakdown";

const item = (
	overrides: Partial<UsageBreakdownItem> = {},
): UsageBreakdownItem => ({
	id: "calls",
	name: "API calls",
	unit: "calls",
	used: 1500,
	included: 1000,
	unitPrice: 2,
	...overrides,
});

describe("breakdownRow", () => {
	it("bills only usage above the included quantity, in started packages of per", () => {
		const row = breakdownRow(item({ per: 100 }));
		expect(row.overage).toBe(500);
		expect(row.per).toBe(100);
		expect(row.cost).toBe(10);
		expect(row.tone).toBe("critical");
	});

	it("bills a started package in full, as the renewal invoice does", () => {
		const row = breakdownRow(
			item({ included: undefined, used: 1501, per: 1000, unitPrice: 10 }),
		);
		expect(row.cost).toBe(20);
	});

	it("drops a started package when the price rounds down", () => {
		const row = breakdownRow(
			item({
				included: undefined,
				used: 1999,
				per: 1000,
				unitPrice: 10,
				round: "down",
			}),
		);
		expect(row.cost).toBe(10);
	});

	it("prices graduated tiers tier by tier with each reached tier's flat price", () => {
		const tiers = [
			{ upTo: 100, unitPrice: 5, flatPrice: 50 },
			{ upTo: 1000, unitPrice: 3 },
			{ upTo: null, unitPrice: 1, flatPrice: 7 },
		];
		const cost = (used: number) =>
			breakdownRow(item({ included: undefined, used, tiers })).cost;
		expect(cost(0)).toBe(0);
		expect(cost(100)).toBe(100 * 5 + 50);
		expect(cost(101)).toBe(100 * 5 + 50 + 3);
		expect(cost(1500)).toBe(100 * 5 + 50 + 900 * 3 + 500 * 1 + 7);
	});

	it("prices volume tiers at the one tier the whole quantity falls in", () => {
		const tiers = [
			{ upTo: null, unitPrice: 1, flatPrice: 7 },
			{ upTo: 100, unitPrice: 5, flatPrice: 50 },
		];
		const cost = (used: number) =>
			breakdownRow(
				item({ included: undefined, used, tiers, tiersMode: "volume" }),
			).cost;
		expect(cost(0)).toBe(0);
		expect(cost(100)).toBe(100 * 5 + 50);
		expect(cost(101)).toBe(101 * 1 + 7);
	});

	it("applies tiers to started packages of per", () => {
		const row = breakdownRow(
			item({
				included: undefined,
				used: 2500,
				per: 1000,
				tiers: [
					{ upTo: 2, unitPrice: 10 },
					{ upTo: null, unitPrice: 4 },
				],
			}),
		);
		expect(row.cost).toBe(2 * 10 + 1 * 4);
	});

	it("bills nothing under the included quantity", () => {
		const row = breakdownRow(item({ used: 800 }));
		expect(row.overage).toBe(0);
		expect(row.cost).toBe(0);
		expect(row.tone).toBe("warning");
	});

	it("keeps pay-as-you-go meters neutral and bills all usage", () => {
		const row = breakdownRow(item({ included: undefined, used: 3 }));
		expect(row.tone).toBe("default");
		expect(row.cost).toBe(6);
	});
});

describe("breakdownTotals", () => {
	it("adds the plan price to usage charges", () => {
		const rows = [breakdownRow(item()), breakdownRow(item({ used: 1100 }))];
		expect(breakdownTotals(rows, undefined)).toEqual({
			usageCharges: 1200,
			total: 1200,
		});
		expect(breakdownTotals(rows, { name: "Pro", price: 50 })).toEqual({
			usageCharges: 1200,
			total: 1250,
		});
	});
});

describe("usageBreakdownFormats", () => {
	it("keeps cents on fractional rates, drops them on whole ones and honours finer precision", () => {
		const { rates } = usageBreakdownFormats("en-US", {
			style: "currency",
			currency: "USD",
			maximumFractionDigits: 4,
		});
		expect(rates.format(0.0025)).toBe("$0.0025");
		expect(rates.format(2)).toBe("$2");
		expect(rates.format(2.5)).toBe("$2.50");
	});

	it("shows a sub-cent rate instead of rounding it to zero", () => {
		const { rates } = usageBreakdownFormats("en-US", {
			style: "currency",
			currency: "USD",
		});
		expect(rates.format(0.0012345)).toBe("$0.0012");
		expect(rates.format(0.5)).toBe("$0.50");
		expect(rates.format(1234.5678)).toBe("$1,234.57");
	});
});
