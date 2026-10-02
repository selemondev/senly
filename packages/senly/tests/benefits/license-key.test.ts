import { describe, expect, test } from "vitest";

import {
	DEFAULT_LICENSE_KEY_PREFIX,
	generateLicenseKey,
	isValidLicenseKeyFormat,
	LICENSE_KEY_ALPHABET,
	maskLicenseKey,
	randomLicenseSegment,
} from "@/core/benefits/license-key";

describe("generateLicenseKey", () => {
	test("uses the default prefix and the XXXXXX-XXXXXX-XXXXXX shape", () => {
		const key = generateLicenseKey();
		expect(key.startsWith(`${DEFAULT_LICENSE_KEY_PREFIX}-`)).toBe(true);
		const [prefix, ...segments] = key.split("-");
		expect(prefix).toBe(DEFAULT_LICENSE_KEY_PREFIX);
		expect(segments).toHaveLength(3);
		for (const segment of segments) {
			expect(segment).toHaveLength(6);
		}
	});

	test("honors a custom prefix", () => {
		const key = generateLicenseKey("ACME");
		expect(key.startsWith("ACME-")).toBe(true);
		expect(isValidLicenseKeyFormat(key)).toBe(true);
	});

	test("only uses unambiguous alphabet characters (no 0/O/1/I/L)", () => {
		for (let i = 0; i < 200; i++) {
			const segment = randomLicenseSegment();
			for (const char of segment) {
				expect(LICENSE_KEY_ALPHABET).toContain(char);
			}
			expect(/[01OIL]/.test(segment)).toBe(false);
		}
	});

	test("produces unique keys across many generations", () => {
		const keys = new Set<string>();
		for (let i = 0; i < 5000; i++) keys.add(generateLicenseKey());
		expect(keys.size).toBe(5000);
	});

	test("generated keys pass the format validator", () => {
		for (let i = 0; i < 100; i++) {
			expect(isValidLicenseKeyFormat(generateLicenseKey())).toBe(true);
		}
	});
});

describe("maskLicenseKey", () => {
	test("reveals the prefix and first segment, masks the rest", () => {
		const key = "SENLY-ABCDEF-GHJKMN-PQRSTU";
		const masked = maskLicenseKey(key);
		expect(masked.startsWith("SENLY-ABCDEF-")).toBe(true);
		expect(masked).not.toContain("GHJKMN");
		expect(masked).not.toContain("PQRSTU");
	});

	test("never exceeds 64 characters (fits the display_key column)", () => {
		const key = generateLicenseKey("A".repeat(20));
		expect(maskLicenseKey(key).length).toBeLessThanOrEqual(64);
	});
});

describe("isValidLicenseKeyFormat", () => {
	test("rejects malformed keys", () => {
		expect(isValidLicenseKeyFormat("SENLY-ABCDEF-GHJKMN")).toBe(false);
		expect(isValidLicenseKeyFormat("SENLY-ABCDE-GHJKMN-PQRSTU")).toBe(false);
		expect(isValidLicenseKeyFormat("not-a-key")).toBe(false);
		// 0 is an ambiguous character, so it is not allowed in a segment.
		expect(isValidLicenseKeyFormat("SENLY-ABCDE0-GHJKMN-PQRSTU")).toBe(false);
	});
});
