import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

type Resource = { id: string };
type Link = Resource & { token: string };
type Visit = Resource & { public_token: string };

describe.skipIf(skip !== null)(
	"payment-link session for a customer on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		test("a session opened from a payment link by a clocked customer is payable at the clock's time", async () => {
			const clock = await app.clock(
				"payment link clock",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, "254708000001");
			const product = await app.request<Resource>("POST", "/products", {
				name: "Team plan",
				type: Product.SERVICE,
			});
			const price = await app.request<Resource>("POST", "/prices", {
				product_id: product.json.id,
				unit_amount: 30_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const link = await app.request<Link>("POST", "/payment_links", {
				line_items: [{ price_id: price.json.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
				test_clock_id: clock.id,
			});
			expect(link.status, JSON.stringify(link.json)).toBe(201);
			const visit = await app.request<Visit>(
				"POST",
				`/payment_links/public/${link.json.token}/sessions`,
				{ email: customer.email },
			);
			expect(visit.status, JSON.stringify(visit.json)).toBe(201);

			const paid = await app.request(
				"POST",
				`/checkout/sessions/public/${visit.json.public_token}/pay`,
				{ phone_number: "0708000001" },
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);
		}, 120_000);
	},
);
