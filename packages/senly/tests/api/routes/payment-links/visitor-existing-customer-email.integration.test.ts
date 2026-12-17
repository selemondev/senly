import {
	BillingInterval,
	Currency,
	Discount,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();
const ATTACKER_PHONE = "0708000001";
const NO_RESPONSE_PHONE = "254708000003";
const MISSING_PRICE = "price_01923f3a-7c2e-7000-8000-000000000999";

type Created = { id: string };
type Session = { id: string; customer_id: string; public_token: string };
type PublicSession = { amount_discount: number; amount_total: number };
type CustomerList = { data: { id: string; email: string }[] };
type SubscriptionList = { data: { id: string; customer_id: string }[] };
type SessionList = { data: { id: string }[] };

describe.skipIf(unavailable !== null)(
	"checkout sessions opened from an email another customer already has (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		// STRUCTURAL: test helper forwards arbitrary JSON route request payloads to app.request.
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
			const product = await created<Created>("/products", {
				name: `Sauti course ${seq} ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			return { victim, product };
		};

		const monthlyPrice = (productId: string) =>
			created<Created>("/prices", {
				product_id: productId,
				unit_amount: 10_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});

		const link = (
			priceId: string,
			extra: {
				trial_period_days?: number;
				allow_promotion_codes?: boolean;
			} = {},
		) =>
			created<{ token: string }>("/payment_links", {
				line_items: [{ price_id: priceId, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/shop",
				checkout: { base_url: "https://duka.example.co.ke" },
				...extra,
			});

		const openAs = (token: string, email: string) =>
			app.request<Session>("POST", `/payment_links/public/${token}/sessions`, {
				email,
				name: "Mallory Otieno",
			});

		const customersWith = async (email: string) =>
			(
				await app.request<CustomerList>(
					"GET",
					`/customers?email=${encodeURIComponent(email)}`,
				)
			).json.data;

		const sessionBody = (priceId: string, email: string) => ({
			mode: "SUBSCRIPTION",
			customer_email: email,
			line_items: [{ price_id: priceId, quantity: 1 }],
			success_url: "/thanks",
			cancel_url: "/shop",
			checkout: { base_url: "https://duka.example.co.ke" },
		});

		it("opens the visitor's session on a new customer and leaves the customer who has that email untouched", async () => {
			const { victim, product } = await victimAndProduct();
			const price = await monthlyPrice(product.id);
			const { token } = await link(price.id, { trial_period_days: 14 });

			const visit = await openAs(token, victim.email.toUpperCase());
			expect(visit.status, JSON.stringify(visit.json)).toBe(201);
			const session = await app.request<Session>(
				"GET",
				`/checkout/sessions/${visit.json.id}`,
			);
			const paid = await app.request(
				"POST",
				`/checkout/sessions/public/${visit.json.public_token}/pay`,
				{ phone_number: ATTACKER_PHONE },
			);
			const holders = await customersWith(victim.email);
			const victimSubscriptions = await app.request<SubscriptionList>(
				"GET",
				`/subscriptions?customer_id=${victim.id}`,
			);
			const victimSessions = await app.request<SessionList>(
				"GET",
				`/checkout/sessions?customer_id=${victim.id}`,
			);
			const buyerSubscriptions = await app.request<SubscriptionList>(
				"GET",
				`/subscriptions?customer_id=${session.json.customer_id}`,
			);

			expect(session.json.customer_id).not.toBe(victim.id);
			expect(paid.status, JSON.stringify(paid.json)).toBeLessThan(300);
			expect(holders.map((customer) => customer.id).toSorted()).toEqual(
				[victim.id, session.json.customer_id].toSorted(),
			);
			expect(victimSubscriptions.json.data).toEqual([]);
			expect(victimSessions.json.data).toEqual([]);
			expect(buyerSubscriptions.json.data).toHaveLength(1);
		}, 120_000);

		it("refuses a promotion code restricted to the existing customer on the visitor's session, and accepts it on a session created with customer_id", async () => {
			const { victim, product } = await victimAndProduct();
			const price = await created<Created>("/prices", {
				product_id: product.id,
				unit_amount: 20_000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			});
			const code = `VIP${seq}${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
			await created("/discounts", {
				code,
				type: Discount.FIXED_AMOUNT,
				amount_off: 15_000,
				currency: Currency.KES,
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
				applies_to_all_customers: false,
				customer_ids: [victim.id],
			});
			const { token } = await link(price.id, { allow_promotion_codes: true });

			const visit = await openAs(token, victim.email);
			expect(visit.status, JSON.stringify(visit.json)).toBe(201);
			await app.request(
				"POST",
				`/checkout/sessions/public/${visit.json.public_token}/discount`,
				{ code },
			);
			const visitorView = await app.request<PublicSession>(
				"GET",
				`/checkout/sessions/public/${visit.json.public_token}`,
			);

			const bound = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: victim.id,
				line_items: [{ price_id: price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/shop",
				checkout: { base_url: "https://duka.example.co.ke" },
				allow_promotion_codes: true,
			});
			await created(
				`/checkout/sessions/public/${bound.public_token}/discount`,
				{ code },
			);
			const boundView = await app.request<PublicSession>(
				"GET",
				`/checkout/sessions/public/${bound.public_token}`,
			);

			expect(visitorView.json).toMatchObject({
				amount_discount: 0,
				amount_total: 20_000,
			});
			expect(boundView.json).toMatchObject({
				amount_discount: 15_000,
				amount_total: 5_000,
			});
		}, 120_000);

		it("creates a new customer for customer_email on POST /checkout/sessions even when another customer has that email", async () => {
			const { victim, product } = await victimAndProduct();
			const price = await monthlyPrice(product.id);

			const first = await created<Session>(
				"/checkout/sessions",
				sessionBody(price.id, victim.email),
			);
			const second = await created<Session>(
				"/checkout/sessions",
				sessionBody(price.id, victim.email),
			);
			const holders = await customersWith(victim.email);

			expect(first.customer_id).not.toBe(victim.id);
			expect(second.customer_id).not.toBe(first.customer_id);
			expect(holders.map((customer) => customer.id).toSorted()).toEqual(
				[victim.id, first.customer_id, second.customer_id].toSorted(),
			);
		}, 120_000);

		it("keeps the customer's balance and saves the paying phone when the server creates the session with customer_id", async () => {
			const { victim, product } = await victimAndProduct();
			const monthly = await monthlyPrice(product.id);
			await created(`/customers/${victim.id}/balance_transactions`, {
				amount: 4_000,
				currency: Currency.KES,
				description: "Goodwill credit",
			});

			const session = await created<Session>("/checkout/sessions", {
				mode: "SUBSCRIPTION",
				customer_id: victim.id,
				line_items: [{ price_id: monthly.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/shop",
				checkout: { base_url: "https://duka.example.co.ke" },
			});
			expect(session.customer_id).toBe(victim.id);
			const paid = await app.request(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: NO_RESPONSE_PHONE },
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);

			const subscriptions = await app.request<{
				data: {
					id: string;
					collection_method: string;
					payment_method_id: string | null;
				}[];
			}>("GET", `/subscriptions?customer_id=${victim.id}`);
			const [subscription] = subscriptions.json.data;
			expect(subscription?.collection_method).toBe("CHARGE_AUTOMATICALLY");
			expect(subscription?.payment_method_id).toBeTruthy();

			const method = await app.request<{
				customer_id: string;
				payer: { type: string; display: string } | null;
			}>("GET", `/payment_methods/${subscription?.payment_method_id}`);
			expect(method.json.customer_id).toBe(victim.id);
			expect(method.json.payer).toEqual({
				type: "phone",
				display: "07••••0003",
			});

			const invoices = await app.request<{
				data: { amount_due: number; status: string }[];
			}>("GET", `/invoices?subscription_id=${subscription?.id}&limit=100`);
			expect(
				invoices.json.data.map((invoice) => [
					invoice.status,
					invoice.amount_due,
				]),
			).toEqual([["OPEN", 6_000]]);
		}, 120_000);

		it("leaves no customer behind when the request is refused, and the same email succeeds on the next request", async () => {
			const { product } = await victimAndProduct();
			const price = await monthlyPrice(product.id);
			const email = `refused-${crypto.randomUUID().slice(0, 8)}@example.co.ke`;

			const refused = await app.request<{ error: { code: string } }>(
				"POST",
				"/checkout/sessions",
				sessionBody(MISSING_PRICE, email),
			);
			const afterRefusal = await customersWith(email);
			const retried = await app.request<Session>(
				"POST",
				"/checkout/sessions",
				sessionBody(price.id, email),
			);
			const afterRetry = await customersWith(email);

			expect([refused.status, refused.json.error.code]).toEqual([
				404,
				"PRICE_NOT_FOUND",
			]);
			expect(afterRefusal).toEqual([]);
			expect(retried.status, JSON.stringify(retried.json)).toBe(201);
			expect(afterRetry.map((customer) => customer.id)).toEqual([
				retried.json.customer_id,
			]);
		}, 120_000);

		it("returns the created session when the same key is retried after a 503, with one customer and one session", async () => {
			const { product } = await victimAndProduct();
			const price = await monthlyPrice(product.id);
			const email = `outage-${crypto.randomUUID().slice(0, 8)}@example.co.ke`;
			const key = crypto.randomUUID();
			const spy = vi
				.spyOn(app.context.internalAdapter, "createCheckoutSession")
				.mockRejectedValueOnce(
					Object.assign(
						new Error("terminating connection due to administrator command"),
						{ code: "57P01" },
					),
				);

			const outage = await app.request(
				"POST",
				"/checkout/sessions",
				sessionBody(price.id, email),
				key,
			);
			spy.mockRestore();
			const afterOutage = await customersWith(email);
			const retried = await app.request<Session>(
				"POST",
				"/checkout/sessions",
				sessionBody(price.id, email),
				key,
			);
			const replayed = await app.request<Session>(
				"POST",
				"/checkout/sessions",
				sessionBody(price.id, email),
				key,
			);
			const afterRetry = await customersWith(email);

			expect(outage.status).toBe(503);
			expect(afterOutage).toEqual([]);
			expect(retried.status, JSON.stringify(retried.json)).toBe(201);
			expect(replayed.json.id).toBe(retried.json.id);
			expect(afterRetry.map((customer) => customer.id)).toEqual([
				retried.json.customer_id,
			]);
		}, 120_000);
	},
);
