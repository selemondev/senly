import { describe, expect, it } from "vitest";

import {
	maskPhone,
	mobileMoneyPhoneNumber,
	validateEmail,
	validateKenyanPhone,
	validateMobileMoneyPhone,
	validatePhone,
} from "../src/validation";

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

	it("requires text on both sides of the at sign and the domain dot", () => {
		for (const email of ["@a.b", "a@.b", "a@b.", "a@b.c@d.e"]) {
			expect(validateEmail(email, "required", "invalid")).toBe("invalid");
		}
		expect(validateEmail("a@b.c", "required", "invalid")).toBeNull();
		expect(validateEmail("a@b.c.d", "required", "invalid")).toBeNull();
		expect(validateEmail("a@b..c", "required", "invalid")).toBeNull();
	});

	it("rejects an internal space after 100,000 domain dots", () => {
		const email = `ada@${"a.".repeat(100_000)}example com`;
		expect(validateEmail(email, "required", "invalid")).toBe("invalid");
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

describe("validateKenyanPhone", () => {
	it("asks for a value when empty", () => {
		expect(validateKenyanPhone(" ", "required", "invalid")).toBe("required");
	});

	it("rejects numbers that are not +254 followed by 9 digits", () => {
		expect(validateKenyanPhone("0712", "required", "invalid")).toBe("invalid");
		expect(validateKenyanPhone("+15551234567", "required", "invalid")).toBe(
			"invalid",
		);
	});

	it("accepts Kenyan numbers written with 0, 254 or +254", () => {
		expect(
			validateKenyanPhone("0712 345 678", "required", "invalid"),
		).toBeNull();
		expect(
			validateKenyanPhone("254712345678", "required", "invalid"),
		).toBeNull();
		expect(
			validateKenyanPhone("+254 712 345 678", "required", "invalid"),
		).toBeNull();
	});
});

describe("validateMobileMoneyPhone", () => {
	const check = (value: string, network: string | null) =>
		validateMobileMoneyPhone(value, network, "required", "invalid", "kenyan");

	it("holds M-Pesa numbers to the Kenyan rule", () => {
		expect(check("+15551234567", "mpesa")).toBe("kenyan");
		expect(check("0712 345 678", "mpesa")).toBeNull();
	});

	it("holds other networks to digits, spaces and +", () => {
		expect(check("+15551234567", "t-kash")).toBeNull();
		expect(check("0712-345-678", null)).toBe("invalid");
	});

	it("asks for a value when empty on any network", () => {
		expect(check(" ", "mpesa")).toBe("required");
		expect(check(" ", "t-kash")).toBe("required");
	});
});

describe("mobileMoneyPhoneNumber", () => {
	it("hands over an M-Pesa number as +254 followed by 9 digits", () => {
		expect(mobileMoneyPhoneNumber(" 0712 345 678 ", "mpesa")).toBe(
			"+254712345678",
		);
	});

	it("hands over other numbers trimmed", () => {
		expect(mobileMoneyPhoneNumber(" 0712 345 678 ", "t-kash")).toBe(
			"0712 345 678",
		);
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
