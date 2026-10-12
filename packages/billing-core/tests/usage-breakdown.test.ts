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
	it("bills only usage above the included quantity, prorated by per", () => {
		const row = breakdownRow(item({ per: 100 }));
		expect(row.overage).toBe(500);
		expect(row.per).toBe(100);
		expect(row.cost).toBe(10);
		expect(row.tone).toBe("critical");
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
