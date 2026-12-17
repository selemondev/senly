import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	createTestClockApp,
	payOpenSubscriptionInvoice,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();
const unix = (iso: string) => Date.parse(iso) / 1000;
const SEAT_PRICE = 3_100;

type Subscription = {
	id: string;
	status: string;
	current_period_start: number;
	current_period_end: number;
	items: { id: string; quantity: number }[];
};
type Invoice = {
	id: string;
	status: string;
	total: number;
	amount_paid: number;
	payment_intent_id: string | null;
	description: string | null;
	lines: { quantity: number; period: { start: number; end: number } }[];
};
type PaymentIntent = { id: string; status: string; amount: number };

describe.skipIf(unavailable !== null)(
	"seats on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T>(
			path: string,
			body: Parameters<TestClockApp["request"]>[2],
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], `${path}: ${JSON.stringify(result.json)}`).toContain(
				result.status,
			);
			return result.json;
		};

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

		it("charges the prorated price of seats added mid-period", async () => {
			const clock = await app.clock("seats", new Date("2030-01-01T00:00:00Z"));
			const customer = await app.customer(clock.id, "254708000001");
			const product = await created<{ id: string }>("/products", {
				name: "Team plan",
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: SEAT_PRICE,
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
				payment_method_id: method.id,
				items: [{ price_id: price.id, quantity: 2 }],
			});
			expect(subscription.status).toBe("INCOMPLETE");
			const [firstIntent] = await paymentIntentsFor(customer.id);
			expect(firstIntent?.status).toBe("REQUIRES_CONFIRMATION");
			await created(`/payment_intents/${firstIntent?.id}/confirm`, {});
			const item = subscription.items[0];
			if (!item) throw new Error("The subscription has no items");
			const [firstInvoice] = await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) => rows.length === 1 && rows[0]?.status === "PAID",
			);
			if (!firstInvoice) throw new Error("No first invoice");
			expect(firstInvoice).toMatchObject({ total: 2 * SEAT_PRICE });

			for (const seat of ["amina", "baraka"]) {
				await created(`/subscription_items/${item.id}/seats`, {
					external_seat_id: seat,
				});
			}
			const full = await app.request(
				"POST",
				`/subscription_items/${item.id}/seats`,
				{ external_seat_id: "chebet" },
			);
			expect(full.status, JSON.stringify(full.json)).toBe(409);

			await app.advance(clock.id, new Date("2030-01-16T00:00:00Z"));
			const updated = await app.request<{ quantity: number }>(
				"PUT",
				`/subscription_items/${item.id}`,
				{ quantity: 5, proration_behavior: "ALWAYS_INVOICE" },
			);
			expect(updated.status, JSON.stringify(updated.json)).toBe(200);
			expect(updated.json.quantity).toBe(5);
			await payOpenSubscriptionInvoice(app, subscription.id, method.id);

			const prorated = Math.round((3 * SEAT_PRICE * 16) / 31);
			const afterChange = await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) =>
					rows.length === 2 && rows.every((row) => row.status === "PAID"),
			);
			const proration = afterChange.find(
				(row) => row.description === "Proration adjustment",
			);
			expect(proration).toMatchObject({
				status: "PAID",
				total: prorated,
				amount_paid: prorated,
				lines: [
					expect.objectContaining({
						period: {
							start: unix("2030-01-16T00:00:00Z"),
							end: unix("2030-02-01T00:00:00Z"),
						},
					}),
				],
			});
			const intent = (
				await app.request<PaymentIntent>(
					"GET",
					`/payment_intents/${proration?.payment_intent_id}`,
				)
			).json;
			expect(intent).toMatchObject({ status: "SUCCEEDED", amount: prorated });

			await created(`/subscription_items/${item.id}/seats`, {
				external_seat_id: "chebet",
			});

			await app.advance(clock.id, new Date("2030-02-01T00:00:01Z"));
			await payOpenSubscriptionInvoice(app, subscription.id, method.id);
			const invoices = await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) =>
					rows.length === 3 && rows.every((row) => row.status === "PAID"),
			);
			const renewal = invoices.find(
				(row) => row.id !== firstInvoice.id && row.id !== proration?.id,
			);
			expect(renewal).toMatchObject({ total: 5 * SEAT_PRICE });
			expect(renewal?.lines).toContainEqual(
				expect.objectContaining({
					quantity: 5,
					period: {
						start: unix("2030-02-01T00:00:00Z"),
						end: unix("2030-03-01T00:00:00Z"),
					},
				}),
			);
			expect(
				(
					await app.request<Subscription>(
						"GET",
						`/subscriptions/${subscription.id}`,
					)
				).json.status,
			).toBe("ACTIVE");

			const paid = new Set(
				(await app.events("invoice.paid")).map((event) =>
					stripPrefix(event.object_id ?? ""),
				),
			);
			expect(invoices.every((row) => paid.has(stripPrefix(row.id)))).toBe(true);
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 240_000);
	},
);
