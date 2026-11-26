import { describe, expect, test } from "vitest";

import { agentOrderCreateCheckoutSessionRequestSchema } from "@/core/schemas/versions/2026-11-26/api/agent-commerce.schema";
import { CheckoutSessionCreateRequestSchema } from "@/core/schemas/versions/2026-11-26/api/checkout-session.schema";

const UUID = "01923f3a-7c2e-7000-8000-000000000001";

const sessionBody = (success_url: string) => ({
	mode: "PAYMENT",
	customer_id: `cus_${UUID}`,
	success_url,
	cancel_url: "/billing/cancel",
	line_items: [{ price_id: `price_${UUID}`, quantity: 1 }],
});

describe("checkout redirect paths", () => {
	test.each([
		"//evil.example",
		"/\\evil.example",
		"/\t/evil.example",
		"/\n/evil.example",
		"/billing\\..\\x",
	])("refuses %j, which a browser resolves off-site", (path) => {
		expect(
			CheckoutSessionCreateRequestSchema.safeParse(sessionBody(path)).success,
		).toBe(false);
		expect(
			agentOrderCreateCheckoutSessionRequestSchema.safeParse({
				success_url: path,
				cancel_url: "/billing/cancel",
				payment_method_id: `pm_${UUID}`,
			}).success,
		).toBe(false);
	});

	test("accepts app-relative paths with queries", () => {
		expect(
			CheckoutSessionCreateRequestSchema.safeParse(
				sessionBody("/billing/success?order=42&ref=a%2Fb"),
			).success,
		).toBe(true);
	});

	test("refuses a quantity past the database integer range", () => {
		const body = sessionBody("/billing/success");
		expect(
			CheckoutSessionCreateRequestSchema.safeParse({
				...body,
				line_items: [{ price_id: `price_${UUID}`, quantity: 2_147_483_648 }],
			}).success,
		).toBe(false);
		expect(
			CheckoutSessionCreateRequestSchema.safeParse({
				...body,
				line_items: [{ price_id: `price_${UUID}`, quantity: 2_147_483_647 }],
			}).success,
		).toBe(true);
	});
});
