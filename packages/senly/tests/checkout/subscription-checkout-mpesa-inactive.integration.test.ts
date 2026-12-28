import { daraja } from "@senly/provider/daraja";
import { simulator } from "@senly/provider/testing";
import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

describe.skipIf(skip !== null)(
	"public SUBSCRIPTION checkout while M-PESA is inactive (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp({
				providers: { mobile: simulator(daraja()) },
			});
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const openSession = async (trialPeriodDays: number | null) => {
			const phone = `+2547120${String(Math.floor(Math.random() * 100_000)).padStart(5, "0")}`;
			const customer = await app.request<{ id: string }>("POST", "/customers", {
				email: `checkout-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Wanjiku",
				phone_number: phone,
			});
			const product = await app.request<{ id: string }>("POST", "/products", {
				name: `Plan ${crypto.randomUUID()}`,
				type: Product.SERVICE,
			});
			const price = await app.request<{ id: string }>("POST", "/prices", {
				product_id: product.json.id,
				unit_amount: 50_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			interface CheckoutSessionBody {
				mode: "SUBSCRIPTION";
				customer_id: string;
				trial_period_days?: number;
				success_url: string;
				cancel_url: string;
				line_items: Array<{ price_id: string; quantity: number }>;
				checkout: { base_url: string };
			}
			const sessionBody: CheckoutSessionBody = {
				mode: "SUBSCRIPTION",
				customer_id: customer.json.id,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: price.json.id, quantity: 1 }],
				checkout: { base_url: "https://shop.example.co.ke" },
			};
			if (trialPeriodDays !== null) {
				sessionBody.trial_period_days = trialPeriodDays;
			}
			const session = await app.request<{ id: string; public_token: string }>(
				"POST",
				"/checkout/sessions",
				sessionBody,
			);
			expect(session.status, JSON.stringify(session.json)).toBe(201);
			return { session: session.json, phone };
		};

		test("a free-trial subscription checkout completes without a payment or a Safaricom call", async () => {
			const { session, phone } = await openSession(14);

			const paid = await app.request<{
				status: string;
				checkout_session_status: string;
			}>("POST", `/checkout/sessions/public/${session.public_token}/pay`, {
				phone_number: phone,
			});

			expect([paid.status, paid.json]).toEqual([
				200,
				{
					object: "payment_attempt",
					status: "not_required",
					checkout_session_status: "COMPLETE",
				},
			]);
			const current =
				await app.database.internalAdapter.findCheckoutSessionById(session.id);
			expect(current).toMatchObject({
				status: "COMPLETE",
				payment_intent_id: null,
			});
			expect(
				await app.database.internalAdapter.findSubscriptionById(
					current?.subscription_id ?? "",
				),
			).toMatchObject({ status: "TRIALING" });
			expect(app.safaricomCalls()).toEqual([]);
		}, 90_000);

		test("a subscription checkout with an amount due today is refused with PAYMENT_METHOD_INACTIVE and starts no subscription", async () => {
			const { session, phone } = await openSession(null);

			const refused = await app.request<{ error: { code: string } }>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: phone },
			);

			expect([refused.status, refused.json.error.code]).toEqual([
				400,
				"PAYMENT_METHOD_INACTIVE",
			]);
			expect(
				await app.database.internalAdapter.findCheckoutSessionById(session.id),
			).toMatchObject({
				status: "OPEN",
				subscription_id: null,
				payment_intent_id: null,
			});
			expect(app.safaricomCalls()).toEqual([]);
		}, 90_000);
	},
);
