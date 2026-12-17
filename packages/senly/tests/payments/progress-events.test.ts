import { describe, expect, it } from "vitest";

import { maskPhoneNumber } from "@/core/payments/progress-events";

describe("maskPhoneNumber", () => {
	it.each([
		["254712343813", "07••••3813"],
		["0712343813", "07••••3813"],
		["+254 712 343 813", "07••••3813"],
		["254112343813", "01••••3813"],
	])("masks %s as %s", (phone, masked) => {
		expect(maskPhoneNumber(phone)).toBe(masked);
	});

	it("hides a number too short to keep any digits", () => {
		expect(maskPhoneNumber("12345")).toBe("••••");
	});
});
