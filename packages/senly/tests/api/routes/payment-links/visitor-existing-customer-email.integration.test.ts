import {
	BillingInterval,
	Currency,
	Discount,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();
const ATTACKER_PHONE = "0708000001";

type LinkSession = { id: string; public_token: string };
type PublicSession = { amount_discount: number; amount_total: number };
type SubscriptionList = { data: { id: string; customer_id: string }[] };

describe.skipIf(unavailable !== null)(
	"a payment link visitor who types an existing customer's email (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T>(path: string, body: unknown): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], `${path}: ${JSON.stringify(result.json)}`).toContain(
				result.status,
			);
			return result.json;
		};

		const victimAndProduct = async () => {
			seq += 1;
			const victim = await created<{ id: string; email: string }>(
				"/customers",
				{
					email: `wanjiku-${seq}-${crypto.randomUUID().slice(0, 8)}@example.co.ke`,
					first_name: "Wanjiku",
					phone_number: `+25471100${String(seq).padStart(4, "0")}`,
				},
			);
			const product = await created<{ id: string }>("/products", {
				name: `Sauti course ${seq} ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			return { victim, product };
		};

		const openAs = (token: string, email: string) =>
			created<LinkSession>(`/payment_links/public/${token}/sessions`, {
				email,
				name: "Mallory Otieno",
			});

		it("a promotion code restricted to one customer is refused to a visitor who only typed that customer's email", async () => {
			const { victim, product } = await victimAndProduct();
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 20_000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			});
			const code = `VIP${seq}${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
			await created("/discounts", {
				code,
				type: Discount.FIXED_AMOUNT,
				value: 15_000,
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
				applies_to_all_customers: false,
				customer_ids: [victim.id],
			});
			const link = await created<{ token: string }>("/payment_links", {
				line_items: [{ price_id: price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/shop",
				checkout: { base_url: "https://duka.example.co.ke" },
				allow_promotion_codes: true,
			});

			const session = await openAs(link.token, victim.email);
			await app.request(
				"POST",
				`/checkout/sessions/public/${session.public_token}/discount`,
				{ code },
			);
			const after = await app.request<PublicSession>(
				"GET",
				`/checkout/sessions/public/${session.public_token}`,
			);

			expect(after.json.amount_discount).toBe(0);
			expect(after.json.amount_total).toBe(20_000);
		}, 120_000);

		it("a visitor who only typed an existing customer's email cannot start a subscription on that customer", async () => {
			const { victim, product } = await victimAndProduct();
			const monthly = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 10_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const link = await created<{ token: string }>("/payment_links", {
				line_items: [{ price_id: monthly.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/shop",
				checkout: { base_url: "https://duka.example.co.ke" },
				trial_period_days: 14,
			});

			const session = await openAs(link.token, victim.email);
			await app.request(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: ATTACKER_PHONE },
			);
			const subscriptions = await app.request<SubscriptionList>(
				"GET",
				`/subscriptions?customer_id=${victim.id}`,
			);

			expect(subscriptions.status).toBe(200);
			expect(subscriptions.json.data).toEqual([]);
		}, 120_000);
	},
);
