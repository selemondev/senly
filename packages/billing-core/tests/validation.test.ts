import { describe, expect, it } from "vitest";

import { maskPhone, validateEmail, validatePhone } from "../src/validation";

describe("validateEmail", () => {
	it("asks for a value when empty or whitespace", () => {
		expect(validateEmail("", "required", "invalid")).toBe("required");
		expect(validateEmail("   ", "required", "invalid")).toBe("required");
	});

	it("rejects addresses without a domain dot, an at sign or with spaces", () => {
		expect(validateEmail("ada@example", "required", "invalid")).toBe("invalid");
		expect(validateEmail("ada.example.com", "required", "invalid")).toBe(
			"invalid",
		);
		expect(validateEmail("ada lovelace@example.com", "r", "invalid")).toBe(
			"invalid",
		);
	});

	it("accepts a trimmed valid address", () => {
		expect(
			validateEmail("  ada@example.com ", "required", "invalid"),
		).toBeNull();
	});
});

describe("validatePhone", () => {
	it("asks for a value when empty", () => {
		expect(validatePhone(" ", "required", "invalid")).toBe("required");
	});

	it("rejects letters, dashes and digit-free input", () => {
		expect(validatePhone("0712abc", "required", "invalid")).toBe("invalid");
		expect(validatePhone("0712-345-678", "required", "invalid")).toBe(
			"invalid",
		);
		expect(validatePhone("+ ", "required", "invalid")).toBe("invalid");
	});

	it("accepts digits, spaces and a leading plus", () => {
		expect(validatePhone("+254 712 345 678", "required", "invalid")).toBeNull();
		expect(validatePhone("0712345678", "required", "invalid")).toBeNull();
	});
});

describe("maskPhone", () => {
	it("keeps the first four and last three digits", () => {
		expect(maskPhone("0712 345 678")).toBe("0712 ···678");
	});

	it("leaves short numbers unmasked but compacted", () => {
		expect(maskPhone("071 234")).toBe("071234");
	});

	it("masks at exactly eight digits", () => {
		expect(maskPhone("07123456")).toBe("0712 ···456");
	});
});
