import { describe, expect, it } from "vitest";

import { fill, plural } from "../src/template";

describe("fill", () => {
	it("replaces every known placeholder", () => {
		expect(fill("{a} and {a} of {b}", { a: 1, b: "two" })).toBe(
			"1 and 1 of two",
		);
	});

	it("leaves unknown placeholders untouched", () => {
		expect(fill("{known} {unknown}", { known: "x" })).toBe("x {unknown}");
	});

	it("keeps zero values", () => {
		expect(fill("{n} left", { n: 0 })).toBe("0 left");
	});

	it("ignores inherited prototype keys", () => {
		expect(fill("Hello {toString} {constructor} {__proto__}", {})).toBe(
			"Hello {toString} {constructor} {__proto__}",
		);
	});
});

describe("plural", () => {
	const rules = new Intl.PluralRules("en");

	it("picks one for a single item and other otherwise", () => {
		expect(plural(rules, 1, "day", "days")).toBe("day");
		expect(plural(rules, 0, "day", "days")).toBe("days");
		expect(plural(rules, 2, "day", "days")).toBe("days");
	});
});
