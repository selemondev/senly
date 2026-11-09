import {
	BillingInterval,
	CheckoutSessionStatus,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

type Resource = { id: string; status?: string };
type Link = Resource & { token: string };
type Visit = { id: string; public_token: string };
type Session = Resource & {
	subscription_id: string | null;
	payment_intent_id: string | null;
};
type Invoice = Resource & { amount_due: number };

describe.skipIf(skip !== null)(
	"payment-link subscription opened with an existing customer's email (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T extends Resource | Visit>(
			path: string,
			body: unknown,
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		test("an expired payment-link session leaves no live subscription or open invoice on the existing customer it named", async () => {
			const clock = await app.clock("payment link abandon", new Date());
			const existing = await app.customer(clock.id, "254708000001");

			const product = await created<Resource>("/products", {
				name: "Team plan",
				type: Product.SERVICE,
			});
			const price = await created<Resource>("/prices", {
				product_id: product.id,
				unit_amount: 30_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const link = await created<Link>("/payment_links", {
				line_items: [{ price_id: price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});

			const visit = await created<Visit>(
				`/payment_links/public/${link.token}/sessions`,
				{ email: existing.email, name: "Someone Else" },
			);
			const paid = await app.request(
				"POST",
				`/checkout/sessions/public/${visit.public_token}/pay`,
				{ phone_number: "0708000004" },
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);

			const session = await app.waitFor(
				async () =>
					(await app.request<Session>("GET", `/checkout/sessions/${visit.id}`))
						.json,
				(row) => row.subscription_id !== null && row.payment_intent_id !== null,
			);
			await app.waitFor(
				async () =>
					(
						await app.request<Resource>(
							"GET",
							`/payment_intents/${session.payment_intent_id}`,
						)
					).json.status,
				(status) =>
					status === PaymentIntentStatus.FAILED ||
					status === PaymentIntentStatus.CANCELED,
			);

			const expired = await app.request<Session>(
				"POST",
				`/checkout/sessions/${visit.id}/expire`,
			);
			expect(expired.status, JSON.stringify(expired.json)).toBe(200);
			expect(expired.json.status).toBe(CheckoutSessionStatus.EXPIRED);

			const subscription = (
				await app.request<Resource>(
					"GET",
					`/subscriptions/${session.subscription_id}`,
				)
			).json;
			const invoices = (
				await app.request<{ data: Invoice[] }>(
					"GET",
					`/invoices?subscription_id=${session.subscription_id}&limit=100`,
				)
			).json.data;

			expect({
				subscription: subscription.status,
				invoices: invoices.map((invoice) => invoice.status),
			}).toEqual({
				subscription: "INCOMPLETE_EXPIRED",
				invoices: ["VOID"],
			});
		}, 180_000);
	},
);
