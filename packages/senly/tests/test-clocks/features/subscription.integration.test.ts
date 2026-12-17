import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	createTestClockApp,
	payOpenSubscriptionInvoice,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

type Json = string | number | boolean | null | Json[] | JsonObject;
type JsonObject = { [key: string]: Json };

const unavailable = testClockUnavailable();
const unix = (iso: string) => Date.parse(iso) / 1000;
const PRICE = 25_000;

type Subscription = {
	id: string;
	status: string;
	trial_start: number | null;
	trial_end: number | null;
	current_period_start: number;
	current_period_end: number;
};
type Invoice = {
	id: string;
	status: string;
	total: number;
	amount_paid: number;
	payment_intent_id: string | null;
};
type PaymentIntent = { id: string; status: string; amount: number };

describe.skipIf(unavailable !== null)(
	"subscription on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T>(path: string, body: JsonObject): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
			return result.json;
		};

		const getSubscription = async (id: string) =>
			(await app.request<Subscription>("GET", `/subscriptions/${id}`)).json;

		const invoicesFor = async (subscriptionId: string) => {
			const { status, json } = await app.request<{ data: Invoice[] }>(
				"GET",
				`/invoices?subscription_id=${subscriptionId}&limit=100`,
			);
			expect(status, JSON.stringify(json)).toBe(200);
			return json.data;
		};

		const paymentIntentsFor = async (customerId: string) => {
			const { json } = await app.request<{ data: PaymentIntent[] }>(
				"GET",
				`/payment_intents?customer_id=${customerId}&limit=100`,
			);
			return json.data;
		};

		const ledgerLegsFor = async (sourceIds: string[]) => {
			const { rows } = await app.database.pool.query<{
				direction: string;
				amount: number;
			}>(
				"select direction, amount from ledger_entries where source_id = any($1::text[])",
				[sourceIds.flatMap((id) => [id, stripPrefix(id)])],
			);
			return rows;
		};

		it("waits for the customer to pay at trial end and each monthly renewal", async () => {
			const clock = await app.clock(
				"subscription",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, "254708000001");
			const product = await created<{ id: string }>("/products", {
				name: "Pro plan",
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: PRICE,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: "+254708000001",
			});

			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				payment_method_id: method.id,
				trial_period_days: 14,
			});
			expect(subscription).toMatchObject({
				status: "TRIALING",
				trial_start: unix("2030-01-01T00:00:00Z"),
				trial_end: unix("2030-01-15T00:00:00Z"),
				current_period_end: unix("2030-01-15T00:00:00Z"),
			});

			await app.advance(clock.id, new Date("2030-01-14T23:59:00Z"));
			expect((await getSubscription(subscription.id)).status).toBe("TRIALING");
			expect(await invoicesFor(subscription.id)).toEqual([]);
			expect(await paymentIntentsFor(customer.id)).toEqual([]);

			await app.advance(clock.id, new Date("2030-01-15T01:00:00Z"));
			await payOpenSubscriptionInvoice(app, subscription.id, method.id);
			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-01-15T00:00:00Z"),
				current_period_end: unix("2030-02-15T00:00:00Z"),
			});
			const firstCharge = await invoicesFor(subscription.id);
			expect(firstCharge).toHaveLength(1);
			expect(firstCharge[0]).toMatchObject({
				status: "PAID",
				total: PRICE,
				amount_paid: PRICE,
			});

			await app.advance(clock.id, new Date("2030-02-15T01:00:00Z"));
			await payOpenSubscriptionInvoice(app, subscription.id, method.id);
			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-02-15T00:00:00Z"),
				current_period_end: unix("2030-03-15T00:00:00Z"),
			});

			await app.advance(clock.id, new Date("2030-03-15T01:00:00Z"));
			await payOpenSubscriptionInvoice(app, subscription.id, method.id);
			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-03-15T00:00:00Z"),
				current_period_end: unix("2030-04-15T00:00:00Z"),
			});

			const invoices = await invoicesFor(subscription.id);
			expect(invoices).toHaveLength(3);
			for (const invoice of invoices) {
				expect(invoice).toMatchObject({
					status: "PAID",
					total: PRICE,
					amount_paid: PRICE,
				});
			}
			const intents = await paymentIntentsFor(customer.id);
			expect(intents.map((intent) => [intent.status, intent.amount])).toEqual(
				invoices.map(() => ["SUCCEEDED", PRICE]),
			);

			const invoiceIds = new Set(invoices.map((row) => stripPrefix(row.id)));
			const paid = (await app.events("invoice.paid")).filter((event) =>
				invoiceIds.has(stripPrefix(event.object_id ?? "")),
			);
			expect(paid).toHaveLength(3);

			const legs = await ledgerLegsFor(intents.map((intent) => intent.id));
			const total = (direction: string) =>
				legs
					.filter((leg) => leg.direction === direction)
					.reduce((sum, leg) => sum + leg.amount, 0);
			expect(total("DEBIT")).toBeGreaterThanOrEqual(3 * PRICE);
			expect(total("DEBIT")).toBe(total("CREDIT"));
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 240_000);
	},
);
