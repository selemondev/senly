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
	it("rounds to a whole percent", () => {
		expect(usagePercent(1, 3)).toBe(33);
		expect(usagePercent(2, 3)).toBe(67);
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
