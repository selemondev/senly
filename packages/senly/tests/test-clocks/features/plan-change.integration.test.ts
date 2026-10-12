// Mid-period upgrade → immediate proration charge → renewal at the new price, paid through the simulator.
import {
	BillingInterval,
	Currency,
	Price,
	Product,
	ProrationBehavior,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

type Json = string | number | boolean | null | Json[] | JsonObject;
type JsonObject = { [key: string]: Json };

const unavailable = testClockUnavailable();
const unix = (iso: string) => Date.parse(iso) / 1000;
const BASIC = 30_000;
const PRO = 60_000;
// Upgraded on Jan 16 with 16 of January's 31 days left: the difference is charged for those days.
const PRORATION = Math.round(((PRO - BASIC) * 16) / 31);

type Subscription = {
	id: string;
	status: string;
	current_period_start: number;
	current_period_end: number;
	items: { price: { id: string } }[];
};
type Invoice = {
	id: string;
	status: string;
	total: number;
	amount_paid: number;
	description: string | null;
	period: { start: number; end: number };
};
type PaymentIntent = {
	id: string;
	status: string;
	amount: number;
	invoice_id: string | null;
};

describe.skipIf(unavailable !== null)(
	"plan change on a test clock (real PostgreSQL + Redis + worker)",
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

		const monthlyPrice = async (name: string, amount: number) => {
			const product = await created<{ id: string }>("/products", {
				name,
				type: Product.SERVICE,
			});
			return created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: amount,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
		};

		const getSubscription = async (id: string) =>
			(await app.request<Subscription>("GET", `/subscriptions/${id}`)).json;

		const invoicesFor = async (subscriptionId: string) => {
			const { status, json } = await app.request<{ data: Invoice[] }>(
				"GET",
				`/invoices?subscription_id=${subscriptionId}&limit=100`,
			);
			expect(status, JSON.stringify(json)).toBe(200);
			return json.data.toSorted((a, b) => a.period.start - b.period.start);
		};

		const paymentIntentsFor = async (customerId: string) => {
			const { json } = await app.request<{ data: PaymentIntent[] }>(
				"GET",
				`/payment_intents?customer_id=${customerId}&limit=100`,
			);
			return json.data;
		};

		it("charges the proration at once on an upgrade, then renews at the new price", async () => {
			const clock = await app.clock(
				"plan change",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, "254708000001");
			const basic = await monthlyPrice("Basic", BASIC);
			const pro = await monthlyPrice("Pro", PRO);
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: "+254708000001",
			});

			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: basic.id, quantity: 1 }],
				payment_method_id: method.id,
			});
			expect(subscription.status).toBe("INCOMPLETE");
			const [firstIntent] = await paymentIntentsFor(customer.id);
			expect(firstIntent).toMatchObject({
				status: "REQUIRES_CONFIRMATION",
				amount: BASIC,
			});
			await created(`/payment_intents/${firstIntent!.id}/confirm`, {});
			await app.waitFor(
				() => getSubscription(subscription.id),
				(row) => row.status === "ACTIVE",
			);

			await app.advance(clock.id, new Date("2030-01-16T00:00:00Z"));
			expect(await invoicesFor(subscription.id)).toHaveLength(1);

			const upgraded = await app.request<Subscription>(
				"PUT",
				`/subscriptions/${subscription.id}`,
				{
					items: [{ price_id: pro.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				},
			);
			expect(upgraded.status, JSON.stringify(upgraded.json)).toBe(200);
			expect(upgraded.json).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-01-01T00:00:00Z"),
				current_period_end: unix("2030-02-01T00:00:00Z"),
				items: [{ price: { id: pro.id } }],
			});

			const afterUpgrade = await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) => rows.length === 2 && rows[1]!.status === "PAID",
			);
			expect(afterUpgrade[1]).toMatchObject({
				description: "Proration adjustment",
				period: {
					start: unix("2030-01-16T00:00:00Z"),
					end: unix("2030-02-01T00:00:00Z"),
				},
				total: PRORATION,
				amount_paid: PRORATION,
			});

			await app.advance(clock.id, new Date("2030-02-01T01:00:00Z"));
			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-02-01T00:00:00Z"),
				current_period_end: unix("2030-03-01T00:00:00Z"),
			});
			const invoices = await invoicesFor(subscription.id);
			expect(
				invoices.map((row) => [row.status, row.total, row.amount_paid]),
			).toEqual([
				["PAID", BASIC, BASIC],
				["PAID", PRORATION, PRORATION],
				["PAID", PRO, PRO],
			]);

			const intents = await paymentIntentsFor(customer.id);
			expect(
				intents.map((intent) => [intent.status, intent.amount]).toSorted(),
			).toEqual(
				[
					["SUCCEEDED", BASIC],
					["SUCCEEDED", PRORATION],
					["SUCCEEDED", PRO],
				].toSorted(),
			);

			const invoiceIds = new Set(invoices.map((row) => stripPrefix(row.id)));
			const paid = (await app.events("invoice.paid")).filter((event) =>
				invoiceIds.has(stripPrefix(event.object_id ?? "")),
			);
			expect(paid).toHaveLength(3);

			const { rows: legs } = await app.database.pool.query<{
				direction: string;
				amount: number;
			}>(
				"select direction, amount from ledger_entries where source_id = any($1::text[])",
				[intents.flatMap((intent) => [intent.id, stripPrefix(intent.id)])],
			);
			const total = (direction: string) =>
				legs
					.filter((leg) => leg.direction === direction)
					.reduce((sum, leg) => sum + leg.amount, 0);
			expect(total("DEBIT")).toBeGreaterThanOrEqual(BASIC + PRORATION + PRO);
			expect(total("DEBIT")).toBe(total("CREDIT"));
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 240_000);
	},
);
