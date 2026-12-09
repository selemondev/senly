import {
	BillingInterval,
	CheckoutSessionStatus,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
} from "@senly/shared";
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

type Resource = { id: string; status?: string };
type Visit = { id: string; public_token: string };
type Session = Resource & {
	subscription_id: string | null;
	payment_intent_id: string | null;
};
type Invoice = Resource & { amount_due: number };
type Intent = Resource & { latest_attempt: { status: string } | null };

describe.skipIf(skip !== null)(
	"subscription session created with an existing customer's customer_id (real PostgreSQL + Redis + worker)",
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
			body: JsonObject,
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		test("an expired subscription session the server created for an existing customer leaves no live subscription or open invoice", async () => {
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
			const visit = await created<Visit>("/checkout/sessions", {
				mode: "SUBSCRIPTION",
				customer_id: existing.id,
				line_items: [{ price_id: price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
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
			const declined = await app.waitFor(
				async () =>
					(
						await app.request<Intent>(
							"GET",
							`/payment_intents/${session.payment_intent_id}`,
						)
					).json,
				(intent) => intent.latest_attempt?.status === "FAILED",
			);
			expect(declined.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);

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
