import { describe, expect, it } from "vitest";

import { usagePercent, usageRatio, usageTone } from "../src/usage";

describe("usageRatio", () => {
	it("divides used by limit", () => {
		expect(usageRatio(25, 100)).toBe(0.25);
	});

	it("treats a zero limit as full once anything is used", () => {
		expect(usageRatio(0, 0)).toBe(0);
		expect(usageRatio(1, 0)).toBe(1);
	});
});

describe("usagePercent", () => {
	it("rounds down to a whole percent", () => {
		expect(usagePercent(1, 3)).toBe(33);
		expect(usagePercent(2, 3)).toBe(66);
		expect(usagePercent(29, 100)).toBe(29);
	});

	it("stays below a threshold until the meter crosses it", () => {
		expect(usagePercent(7_996, 10_000)).toBe(79);
		expect(usagePercent(999_999_999, 1_000_000_000)).toBe(99);
		expect(usagePercent(1, 0)).toBe(100);
	});
});

describe("usageTone", () => {
	it("switches at 80% and 100%", () => {
		expect(usageTone(0.79)).toBe("default");
		expect(usageTone(0.8)).toBe("warning");
		expect(usageTone(0.99)).toBe("warning");
		expect(usageTone(1)).toBe("critical");
	});
});
