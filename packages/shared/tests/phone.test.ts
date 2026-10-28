import { describe, expect, it } from "vitest";

import { KENYAN_PHONE_PATTERN, toKenyanPhoneNumber } from "../src/index.js";

describe("toKenyanPhoneNumber", () => {
	it("turns the common Kenyan shapes into +254 followed by 9 digits", () => {
		expect(toKenyanPhoneNumber("0712 345 678")).toBe("+254712345678");
		expect(toKenyanPhoneNumber("254712345678")).toBe("+254712345678");
		expect(toKenyanPhoneNumber(" +254 712 345 678 ")).toBe("+254712345678");
		expect(toKenyanPhoneNumber("0110345678")).toBe("+254110345678");
	});

	it("returns null for numbers the API rejects", () => {
		expect(toKenyanPhoneNumber("0712")).toBeNull();
		expect(toKenyanPhoneNumber("+15551234567")).toBeNull();
		expect(toKenyanPhoneNumber("+2547123456789")).toBeNull();
		expect(toKenyanPhoneNumber("07123456789")).toBeNull();
		expect(toKenyanPhoneNumber("0712-345-678")).toBeNull();
		expect(toKenyanPhoneNumber("")).toBeNull();
	});

	it("only returns values the API pattern accepts", () => {
		const normalized = toKenyanPhoneNumber("0712 345 678");
		expect(normalized && KENYAN_PHONE_PATTERN.test(normalized)).toBe(true);
	});
});
