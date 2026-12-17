import { describe, expect, it } from "vitest";

import { compareVersions, parseVersion } from "../../src/upgrade/version";

const order = (a: string, b: string): number => {
	const left = parseVersion(a);
	const right = parseVersion(b);
	if (left === null || right === null) throw new Error(`${a} or ${b}`);
	return compareVersions(left, right);
};

describe("parseVersion", () => {
	it("reads major, minor, patch and prerelease", () => {
		expect(parseVersion("v1.2.3-beta.4+build")).toEqual({
			major: 1,
			minor: 2,
			patch: 3,
			prerelease: ["beta", "4"],
		});
	});

	it.each(["1.2", "latest", "1.2.x", ""])("rejects %j", (text) => {
		expect(parseVersion(text)).toBeNull();
	});
});

describe("compareVersions", () => {
	it("orders by major, minor and patch numerically", () => {
		expect(order("1.10.0", "1.9.0")).toBe(1);
		expect(order("2.0.0", "10.0.0")).toBe(-1);
		expect(order("1.2.3", "1.2.3")).toBe(0);
	});

	it("puts a prerelease before its release and orders prereleases", () => {
		expect(order("2.0.0-rc.1", "2.0.0")).toBe(-1);
		expect(order("2.0.0-beta.2", "2.0.0-beta.10")).toBe(-1);
		expect(order("2.0.0-alpha", "2.0.0-alpha.1")).toBe(-1);
		expect(order("2.0.0-1", "2.0.0-beta")).toBe(-1);
	});
});
