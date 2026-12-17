import { describe, expect, test } from "vitest";

import {
	checkoutPaymentDescription,
	requirePaymentPhoneNumber,
} from "@/core/api/routes/pay/link-payment";

describe("requirePaymentPhoneNumber", () => {
	test.each(["0742643813", "254742643813", "+254742643813", "0742 643 813"])(
		"turns %s into +254742643813",
		(phone) => {
			expect(requirePaymentPhoneNumber({ phone_number: phone })).toBe(
				"+254742643813",
			);
		},
	);
});

describe("checkoutPaymentDescription", () => {
	const sessionId = "cs_01a19000-0000-7000-8000-000000000001";

	test("names the product for one line", () => {
		expect(
			checkoutPaymentDescription(sessionId, [{ description: "Day pass" }]),
		).toBe("Day pass");
	});

	test("names the first product and counts the rest for two lines", () => {
		expect(
			checkoutPaymentDescription(sessionId, [
				{ description: "Day pass" },
				{ description: "Locker" },
			]),
		).toBe("Day pass and 1 more item");
	});

	test("counts every other line in plural", () => {
		expect(
			checkoutPaymentDescription(sessionId, [
				{ description: "Day pass" },
				{ description: "Locker" },
				{ description: "Towel" },
			]),
		).toBe("Day pass and 2 more items");
	});

	test("falls back to the session id when no line has a product name", () => {
		expect(checkoutPaymentDescription(sessionId, [{ description: "  " }])).toBe(
			`Checkout session ${sessionId}`,
		);
	});
});
