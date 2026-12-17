import {
	BillingInterval,
	Currency,
	Model,
	Price,
	Product,
	UsageAggregation,
} from "@senly/shared";
import { uuidv7 } from "uuidv7";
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
const BASE_PRICE = 1_000;
const TIERS = [
	{ up_to: 100, unit_amount: 10 },
	{ up_to: null, unit_amount: 5 },
] as const;

type Subscription = {
	id: string;
	status: string;
	current_period_start: number;
	current_period_end: number;
	items: { id: string; price: { id: string } }[];
};
type InvoiceLine = {
	price_id: string | null;
	description: string;
	quantity: number;
	amount: number;
	period: { start: number; end: number };
};
type Invoice = {
	id: string;
	status: string;
	total: number;
	amount_paid: number;
	lines: InvoiceLine[];
};
type PaymentIntent = { id: string; status: string; amount: number };
type UsageRecord = { id: string; quantity: number; recorded_at: number };

describe.skipIf(unavailable !== null)(
	"usage on a test clock (real PostgreSQL + Redis + worker)",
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

		it("bills the period's reported usage on the renewal invoice", async () => {
			const clock = await app.clock("usage", new Date("2030-01-01T00:00:00Z"));
			const customer = await app.customer(clock.id, "254708000001");
			const product = await created<{ id: string }>("/products", {
				name: "API plan",
				type: Product.SERVICE,
			});
			const base = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: BASE_PRICE,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const usage = await created<{ id: string }>("/prices", {
				product_id: product.id,
				currency: Currency.KES,
				type: Price.RECURRING,
				pricing_model: Model.TIERED,
				usage_aggregation: UsageAggregation.SUM,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			await created(`/prices/${usage.id}/tiers`, { tiers: TIERS });
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: "+254708000001",
			});
			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customer.id,
				payment_method_id: method.id,
				items: [
					{ price_id: base.id, quantity: 1 },
					{ price_id: usage.id, quantity: 1 },
				],
			});
			const usageItem = subscription.items.find(
				(item) => item.price.id === usage.id,
			);
			if (!usageItem) throw new Error("The subscription has no usage item");

			expect(subscription.status).toBe("INCOMPLETE");
			const [firstIntent] = await paymentIntentsFor(customer.id);
			expect(firstIntent?.status).toBe("REQUIRES_CONFIRMATION");
			await created(`/payment_intents/${firstIntent?.id}/confirm`, {});
			const opening = TIERS[0].unit_amount;
			const firstInvoice = await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) => rows.length === 1 && rows[0]?.status === "PAID",
			);
			expect(firstInvoice[0]).toMatchObject({
				total: BASE_PRICE,
				amount_paid: BASE_PRICE,
			});
			expect(
				firstInvoice[0]?.lines.find((line) => line.description === "Rounding"),
			).toMatchObject({ amount: -opening });

			await app.advance(clock.id, new Date("2030-01-10T09:00:00Z"));
			const morning = await created<UsageRecord>("/usage_records", {
				subscription_item_id: usageItem.id,
				quantity: 100,
				idempotency_key: uuidv7(),
			});
			expect(morning.recorded_at).toBe(unix("2030-01-10T09:00:00Z"));
			await app.advance(clock.id, new Date("2030-01-20T15:00:00Z"));
			await created("/usage_records", {
				subscription_item_id: usageItem.id,
				quantity: 50,
				idempotency_key: uuidv7(),
			});

			await app.advance(clock.id, new Date("2030-02-01T01:00:01Z"));
			await payOpenSubscriptionInvoice(app, subscription.id, method.id);
			expect(
				(
					await app.request<Subscription>(
						"GET",
						`/subscriptions/${subscription.id}`,
					)
				).json,
			).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-02-01T00:00:00Z"),
				current_period_end: unix("2030-03-01T00:00:00Z"),
			});

			const invoices = await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) =>
					rows.length === 2 && rows.every((row) => row.status === "PAID"),
			);
			const renewal = invoices.find((row) => row.id !== firstInvoice[0]?.id);
			if (!renewal) throw new Error("No renewal invoice");
			const usageAmount = 100 * 10 + 50 * 5;
			expect(renewal.lines).toContainEqual(
				expect.objectContaining({
					price_id: usage.id,
					description: expect.stringContaining("150 reported units"),
					quantity: 150,
					amount: usageAmount,
					period: {
						start: unix("2030-01-01T00:00:00Z"),
						end: unix("2030-02-01T00:00:00Z"),
					},
				}),
			);
			const renewalGross = BASE_PRICE + opening + usageAmount;
			const renewalCharge = Math.floor((renewalGross + 50) / 100) * 100;
			expect(renewal).toMatchObject({
				total: renewalCharge,
				amount_paid: renewalCharge,
			});
			expect(
				renewal.lines.find((line) => line.description === "Rounding"),
			).toMatchObject({ amount: renewalCharge - renewalGross });

			const intents = await paymentIntentsFor(customer.id);
			expect(
				intents
					.map((intent) => [intent.status, intent.amount])
					.toSorted((a, b) => Number(a[1]) - Number(b[1])),
			).toEqual([
				["SUCCEEDED", BASE_PRICE],
				["SUCCEEDED", renewalCharge],
			]);
			const paid = new Set(
				(await app.events("invoice.paid")).map((event) =>
					stripPrefix(event.object_id ?? ""),
				),
			);
			expect(paid.has(stripPrefix(renewal.id))).toBe(true);
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 240_000);
	},
);
