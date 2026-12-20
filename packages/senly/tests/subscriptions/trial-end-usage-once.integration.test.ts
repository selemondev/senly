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

import {
	createTestClockApp,
	payOpenSubscriptionInvoice,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();

type Subscription = {
	id: string;
	status: string;
	items: { id: string; price: { id: string } }[];
};
type InvoiceLine = {
	price_id: string | null;
	quantity: number;
	amount: number;
	description: string;
};
type Invoice = { id: string; status: string; lines: InvoiceLine[] };

describe.skipIf(unavailable !== null)(
	"usage across a trial end on a test clock (real PostgreSQL + Redis + worker)",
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

		it("bills each reported unit after the trial on exactly one invoice", async () => {
			const clock = await app.clock(
				"trial usage",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, "254708000001");
			const product = await created<{ id: string }>("/products", {
				name: "API plan",
				type: Product.SERVICE,
			});
			const base = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 1_000,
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
			await created(`/prices/${usage.id}/tiers`, {
				tiers: [{ up_to: null, unit_amount: 10 }],
			});
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: "+254708000001",
			});
			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customer.id,
				payment_method_id: method.id,
				trial_period_days: 14,
				items: [
					{ price_id: base.id, quantity: 1 },
					{ price_id: usage.id, quantity: 1 },
				],
			});
			const usageItem = subscription.items.find(
				(item) => item.price.id === usage.id,
			);
			if (!usageItem) throw new Error("The subscription has no usage item");

			await app.advance(clock.id, new Date("2030-01-15T00:00:00Z"));
			await created("/usage_records", {
				subscription_item_id: usageItem.id,
				quantity: 70,
				idempotency_key: uuidv7(),
			});
			await app.advance(clock.id, new Date("2030-01-15T01:00:00Z"));
			await payOpenSubscriptionInvoice(app, subscription.id, method.id);
			await app.advance(clock.id, new Date("2030-01-25T09:00:00Z"));
			await created("/usage_records", {
				subscription_item_id: usageItem.id,
				quantity: 30,
				idempotency_key: uuidv7(),
			});
			await app.advance(clock.id, new Date("2030-02-15T03:00:00Z"));
			await payOpenSubscriptionInvoice(app, subscription.id, method.id);

			const invoices = await app.waitFor(
				async () =>
					(
						await app.request<{ data: Invoice[] }>(
							"GET",
							`/invoices?subscription_id=${subscription.id}&limit=100`,
						)
					).json.data,
				(rows) =>
					rows.length >= 2 && rows.every((row) => row.status === "PAID"),
			);
			expect(
				invoices
					.flatMap((invoice) => invoice.lines)
					.filter(
						(line) =>
							line.price_id === usage.id &&
							line.description.includes("reported units"),
					)
					.map((line) => line.quantity),
			).toEqual([100]);
		}, 240_000);
	},
);
