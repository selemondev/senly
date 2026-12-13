import { describe, expect, it } from "vitest";

import { packageQuantity } from "../src/index.js";

describe("billable package count", () => {
	it("keeps ungrouped quantities and defaults partial packages to rounding up", () => {
		expect(packageQuantity(120, null, null)).toBe(120);
		expect(packageQuantity(120, 100, null)).toBe(2);
		expect(packageQuantity(120, 100, "DOWN")).toBe(1);
		expect(packageQuantity(200, 100, "UP")).toBe(2);
	});
	it("rounds to the nearest package, including zero and exact halves", () => {
		for (const [units, size, count] of [
			[0, 100, 0],
			[49, 100, 0],
			[50, 100, 1],
			[149, 100, 1],
			[150, 100, 2],
			[200, 100, 2],
			[7, 5, 1],
			[8, 5, 2],
			[9007199254740991, 3, 3002399751580330],
		] as const) {
			expect(packageQuantity(units, size, "NEAREST")).toBe(count);
		}
	});
	it("refuses invalid counts, sizes and rounding modes", () => {
		for (const invalid of [-1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
			expect(() => packageQuantity(invalid, 10, "UP")).toThrow(RangeError);
			expect(() => packageQuantity(10, invalid, "UP")).toThrow(RangeError);
		}
		expect(() => packageQuantity(10, 0, "UP")).toThrow(RangeError);
		expect(() => packageQuantity(10, 2, "invalid")).toThrow(RangeError);
	});
});
