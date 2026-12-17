import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

type Resource = { id: string };
type Session = Resource & { public_token: string };

describe.skipIf(skip !== null)(
	"checkout session for a customer on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		test("a session the server creates for a clocked customer is payable at the clock's time", async () => {
			const clock = await app.clock(
				"checkout session clock",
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
			const session = await app.request<Session>("POST", "/checkout/sessions", {
				mode: "SUBSCRIPTION",
				customer_id: customer.id,
				line_items: [{ price_id: price.json.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			expect(session.status, JSON.stringify(session.json)).toBe(201);

			const paid = await app.request(
				"POST",
				`/checkout/sessions/public/${session.json.public_token}/pay`,
				{ phone_number: "0708000001" },
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);
		}, 120_000);
	},
);
