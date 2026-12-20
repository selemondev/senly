import { Currency, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type {
	JsonObject,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

describe.skipIf(skip !== null)(
	"public SUBSCRIPTION checkout total during a trial (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T extends { id: string }>(
			path: string,
			body: JsonObject,
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		test("a 14-day trial SUBSCRIPTION checkout shows the amount_total its pay call charges", async () => {
			const clock = await app.clock("trial checkout");
			const customer = await app.customer(clock.id, "254712000555");
			const product = await created<{ id: string }>("/products", {
				name: "Trial plan",
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 50_000,
				currency: Currency.KES,
				type: "RECURRING",
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			const session = await created<{ id: string; public_token: string }>(
				"/checkout/sessions",
				{
					mode: "SUBSCRIPTION",
					customer_id: customer.id,
					trial_period_days: 14,
					success_url: "/thanks",
					cancel_url: "/cancel",
					line_items: [{ price_id: price.id, quantity: 1 }],
					checkout: { base_url: "https://shop.example.co.ke" },
				},
			);

			const view = (
				await app.request<{ amount_total: number }>(
					"GET",
					`/checkout/sessions/public/${session.public_token}`,
				)
			).json;
			const paid = await app.request<{ status: string }>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: "254712000555" },
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(200);
			expect(paid.json.status).toBe("not_required");

			expect(view.amount_total).toBe(0);

			const reopened = await app.request(
				"GET",
				`/checkout/sessions/public/${session.public_token}/payment_options`,
			);
			expect(reopened.status).toBe(410);
			expect(reopened.json).toMatchObject({
				error: {
					code: "CHECKOUT_SESSION_NOT_PAYABLE",
					message: "This checkout session is complete.",
					context: { reason: "complete" },
				},
			});
		}, 120_000);
	},
);
