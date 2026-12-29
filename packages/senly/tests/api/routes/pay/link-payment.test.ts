import { definePaymentProvider } from "@senly/provider";
import { daraja } from "@senly/provider/daraja";
import { describe, expect, test } from "vitest";

import {
	checkoutPaymentDescription,
	requirePaymentPhoneNumber,
} from "@/core/api/routes/pay/link-payment";
import { captureProviders } from "@/core/providers/configured";
import { installCatalog } from "@/test-support/provider-scope";

describe("requirePaymentPhoneNumber", () => {
	test("the selected currency decides whose local phone format is accepted", () => {
		const bank = definePaymentProvider({
			id: "bank",
			name: "Bank",
			version: 1,
			methods: {
				phone: {
					name: "Mobile",
					type: "mobile_money",
					flow: "PUSH_PROMPT",
					currencies: ["UGX"],
				},
			},
			callbacks: { result: { method: "POST", type: "event", path: "/result" } },
			create() {
				throw new Error("validating a number must not connect");
			},
		});
		const restore = installCatalog(
			captureProviders({ providers: { shop: daraja(), bank: bank() } }),
		);
		try {
			expect(
				requirePaymentPhoneNumber({ phone_number: "+256712345678" }, "UGX"),
			).toBe("+256712345678");
			expect(() =>
				requirePaymentPhoneNumber({ phone_number: "0712345678" }, "UGX"),
			).toThrow();
			expect(
				requirePaymentPhoneNumber({ phone_number: "0712345678" }, "KES"),
			).toBe("+254712345678");
			expect(() =>
				requirePaymentPhoneNumber({ phone_number: "+256712345678" }, "KES"),
			).toThrow();
		} finally {
			restore();
		}
	});
	test.each(["0742643813", "254742643813", "+254742643813", "0742 643 813"])(
		"turns %s into +254742643813",
		(phone) => {
			const restore = installCatalog(
				captureProviders({ providers: { local: daraja() } }),
			);
			try {
				expect(requirePaymentPhoneNumber({ phone_number: phone })).toBe(
					"+254742643813",
				);
			} finally {
				restore();
			}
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
