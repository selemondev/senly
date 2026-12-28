import {
	comparePhones,
	hashedMsisdnMatches,
	maskedPhoneMatches,
} from "@senly/provider/daraja/protocol";
import { describe, expect, test } from "vitest";

describe("maskedPhoneMatches", () => {
	test.each([
		["254712345678", "254712345678", true],
		["254712345678", "254712345679", false],
		["2547 ***** 678", "254712345678", true],
		["2547 ***** 678", "254712345679", false],
		["0712***678", "254712345678", true],
		["0712345678", "254712345678", true],
		["712345678", "+254712345678", true],
		["2547***678", "254712345678", false],
		["254712***678", "254712345***", true],
		["254712***678", "254799***678", false],
		["", "254712345678", false],
		[
			"2b2a5c0e1e4e0b3b6f7d4f2a8c9e1d3f5a7b9c0d2e4f6a8b0c1d3e5f7a9b1c3d",
			"254712345678",
			false,
		],
	])("%s against %s is %s", (shown, other, expected) => {
		expect(maskedPhoneMatches(shown, other)).toBe(expected);
	});

	test("numbers that are not 12 digits long cannot be judged", () => {
		expect(comparePhones("2547***678", "254712345678")).toBe("unknown");
		expect(comparePhones("254799***678", "254712345678")).toBe("mismatch");
	});
});

describe("hashedMsisdnMatches", () => {
	const hash =
		"7132104d6aae9c3fac82095a42c2817952bca48e09d98d5bf4ac08218982fb90";

	test("a clean number is compared with the hash, a masked one is not judged", () => {
		expect(hashedMsisdnMatches(hash, "254712345678")).toBe("match");
		expect(hashedMsisdnMatches(hash, "0712345678")).toBe("match");
		expect(hashedMsisdnMatches(hash, "254712345679")).toBe("mismatch");
		expect(hashedMsisdnMatches(hash, "2547***678")).toBe("unknown");
	});
});
