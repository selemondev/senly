// A credits pack bought by STK tops up the meter balance; the renewal invoice spends it before billing usage.
import {
	BenefitType,
	BillingInterval,
	Currency,
	Model,
	Price,
	Product,
	UsageAggregation,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();
const unix = (iso: string) => Date.parse(iso) / 1000;
const PACK_PRICE = 500;
const PACK_UNITS = 100;
const BASE_PRICE = 1_000;
const UNIT_PRICE = 20;

type Subscription = {
	id: string;
	status: string;
	current_period_start: number;
	current_period_end: number;
};
type Invoice = {
	id: string;
	status: string;
	total: number;
	amount_paid: number;
	lines: {
		price_id: string | null;
		description: string;
		quantity: number;
		amount: number;
	}[];
};
type PaymentIntent = { id: string; status: string; amount: number };
type MeterUsage = { available_credits: number; measured_usage: number };

describe.skipIf(unavailable !== null)(
	"prepaid credits on a test clock (real PostgreSQL + Redis + worker)",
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

		const paymentIntentsFor = async (customerId: string) => {
			const { json } = await app.request<{ data: PaymentIntent[] }>(
				"GET",
				`/payment_intents?customer_id=${customerId}&limit=100`,
			);
			return json.data;
		};

		it("tops up credits, then spends them on the renewal invoice", async () => {
			const clock = await app.clock(
				"credits",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await created<{ id: string; external_id: string }>(
				"/customers",
				{
					email: `credits-${crypto.randomUUID().slice(0, 8)}@example.com`,
					first_name: "Wanjiku",
					phone_number: "+254708000001",
					external_id: `credits-${crypto.randomUUID().slice(0, 8)}`,
					test_clock_id: clock.id,
				},
			);
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: "+254708000001",
			});
			const meterSlug = `api-calls-${crypto.randomUUID().slice(0, 8)}`;
			const meter = await created<{ id: string }>("/meters", {
				name: "API calls",
				slug: meterSlug,
				event_name: meterSlug,
				aggregation: UsageAggregation.SUM,
				aggregation_property: "calls",
			});
			const meterUsage = async () => {
				const { status, json } = await app.request<MeterUsage>(
					"GET",
					`/meters/${meter.id}/usage?customer_id=${customer.id}&period_start=2030-01-01T00:00:00Z&period_end=2030-02-01T00:00:00Z`,
				);
				expect(status, JSON.stringify(json)).toBe(200);
				return json;
			};
			const balance = async () => (await meterUsage()).available_credits;

			// Top up: a one-time pack whose benefit grants meter credits, bought through an agent order.
			const pack = await created<{ id: string }>("/products", {
				name: "100 API calls",
				type: Product.SERVICE,
			});
			const packPrice = await created<{ id: string }>("/prices", {
				product_id: pack.id,
				unit_amount: PACK_PRICE,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			});
			const benefit = await created<{ id: string }>("/benefits", {
				type: BenefitType.CREDITS,
				name: "100 API calls",
				slug: `credits-${crypto.randomUUID().slice(0, 8)}`,
				properties: { meter_slug: meterSlug, units: PACK_UNITS },
			});
			await created(`/products/${pack.id}/benefits`, {
				benefit_id: benefit.id,
			});
			const identity = await created<{ id: string }>("/agents/identities", {
				name: "credits agent",
			});
			const policy = await created<{ id: string }>("/agents/policies", {
				agent_identity_id: identity.id,
				name: "credits policy",
				max_amount: 1_000_000,
			});
			const quote = await created<{ id: string }>("/agents/quotes", {
				agent_identity_id: identity.id,
				customer_id: customer.id,
				authorization_policy_id: policy.id,
				line_items: [{ price_id: packPrice.id, quantity: 1 }],
			});
			const order = await created<{ id: string }>("/agents/orders", {
				quote_id: quote.id,
			});
			await created(`/agents/orders/${order.id}/approve`, {
				approved_by_type: "human",
				approved_by_id: "operator-1",
			});
			const checkout = await created<{
				order: { payment_intent_id: string | null };
			}>(`/agents/orders/${order.id}/checkout_session`, {
				payment_method_id: method.id,
				success_url: "/success",
				cancel_url: "/cancel",
			});
			const packIntentId = checkout.order.payment_intent_id;
			if (!packIntentId)
				throw new Error("The checkout created no payment intent");
			expect(await balance()).toBe(0);
			await created(`/payment_intents/${packIntentId}/confirm`, {});
			await app.waitFor(balance, (available) => available === PACK_UNITS);

			// Spend: a plan that bills metered calls per unit.
			const plan = await created<{ id: string }>("/products", {
				name: "API plan",
				type: Product.SERVICE,
			});
			const base = await created<{ id: string }>("/prices", {
				product_id: plan.id,
				unit_amount: BASE_PRICE,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const metered = await created<{ id: string }>("/prices", {
				product_id: plan.id,
				meter_id: meter.id,
				unit_amount: UNIT_PRICE,
				currency: Currency.KES,
				type: Price.METERED,
				pricing_model: Model.PER_UNIT,
				usage_aggregation: UsageAggregation.SUM,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customer.id,
				payment_method_id: method.id,
				items: [
					{ price_id: base.id, quantity: 1 },
					{ price_id: metered.id, quantity: 1 },
				],
			});
			expect(subscription.status).toBe("INCOMPLETE");
			const firstIntent = (await paymentIntentsFor(customer.id)).find(
				(intent) => intent.status === "REQUIRES_CONFIRMATION",
			);
			expect(firstIntent?.amount).toBe(BASE_PRICE);
			await created(`/payment_intents/${firstIntent?.id}/confirm`, {});
			await app.waitFor(
				async () =>
					(
						await app.request<Subscription>(
							"GET",
							`/subscriptions/${subscription.id}`,
						)
					).json.status,
				(status) => status === "ACTIVE",
			);
			const invoices = async () => {
				const { status, json } = await app.request<{ data: Invoice[] }>(
					"GET",
					`/invoices?subscription_id=${subscription.id}&limit=100`,
				);
				expect(status, JSON.stringify(json)).toBe(200);
				return json.data;
			};
			const [firstInvoice] = await invoices();

			await app.advance(clock.id, new Date("2030-01-12T10:00:00Z"));
			await created("/meter_events", {
				external_customer_id: customer.external_id,
				event_name: meterSlug,
				idempotency_key: crypto.randomUUID(),
				properties: { calls: 150 },
			});
			// Credits are spent when the period is invoiced, not when usage arrives.
			expect(await meterUsage()).toMatchObject({
				measured_usage: 150,
				available_credits: PACK_UNITS,
			});

			await app.advance(clock.id, new Date("2030-02-01T00:00:01Z"));
			const renewal = await app.waitFor(
				async () =>
					(await invoices()).find((row) => row.id !== firstInvoice?.id),
				(row) => row?.status === "PAID",
			);
			const billable = 150 - PACK_UNITS;
			expect(
				renewal?.lines.find((line) => line.price_id === metered.id),
			).toMatchObject({
				description: expect.stringContaining(
					`${PACK_UNITS} credited; ${billable} billable`,
				),
				quantity: billable,
				amount: billable * UNIT_PRICE,
			});
			expect(renewal).toMatchObject({
				total: BASE_PRICE + billable * UNIT_PRICE,
				amount_paid: BASE_PRICE + billable * UNIT_PRICE,
			});
			expect(await balance()).toBe(0);

			const intents = await paymentIntentsFor(customer.id);
			expect(
				intents.map((intent) => intent.amount).toSorted((a, b) => a - b),
			).toEqual(
				[PACK_PRICE, BASE_PRICE, BASE_PRICE + billable * UNIT_PRICE].toSorted(
					(a, b) => a - b,
				),
			);
			expect(intents.every((intent) => intent.status === "SUCCEEDED")).toBe(
				true,
			);
			const paid = new Set(
				(await app.events("invoice.paid")).map((event) =>
					stripPrefix(event.object_id ?? ""),
				),
			);
			expect(paid.has(stripPrefix(renewal?.id ?? ""))).toBe(true);
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 240_000);
	},
);
