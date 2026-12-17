import { BillingInterval, Currency, Price, Product } from "@senly/shared";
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

type Resource = { id: string };
type Failure = { error: { code: string } };
type Session = Resource & {
	public_token: string;
	status: string;
	subscription_id: string | null;
	payment_intent_id: string | null;
};
type SessionBodyExtra = {
	customer_email?: string;
	customer_id?: string;
	trial_period_days?: number;
	payment_method_id?: string;
};

const count = async (app: TestClockApp, sql: string, params: unknown[]) => {
	const { rows } = await app.database.pool.query<{ count: string }>(
		sql,
		params,
	);
	return Number(rows[0]?.count);
};

describe.skipIf(skip !== null)(
	"checkout session refusals (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let product: Resource;
		let oneTime: Resource;
		let monthly: Resource;
		let yearly: Resource;

		beforeAll(async () => {
			app = await createTestClockApp();
			product = await created<Resource>("/products", {
				name: "Team plan",
				type: Product.SERVICE,
			});
			oneTime = await created<Resource>("/prices", {
				product_id: product.id,
				unit_amount: 50_000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			});
			monthly = await newMonthlyPrice();
			yearly = await created<Resource>("/prices", {
				product_id: product.id,
				unit_amount: 300_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.YEAR,
				billing_interval_count: 1,
			});
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		// STRUCTURAL: test helper forwards arbitrary JSON request bodies to app.request.
		async function created<T>(path: string, body: unknown): Promise<T> {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		}

		function newMonthlyPrice() {
			return created<Resource>("/prices", {
				product_id: product.id,
				unit_amount: 30_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
		}

		const sessionBody = (
			mode: "PAYMENT" | "SUBSCRIPTION",
			priceIds: string[],
			extra: SessionBodyExtra = {},
		) => ({
			mode,
			line_items: priceIds.map((price_id) => ({ price_id, quantity: 1 })),
			success_url: "/thanks",
			cancel_url: "/cancel",
			checkout: { base_url: "https://shop.example.co.ke" },
			...extra,
		});

		const sessionCount = () =>
			count(app, "select count(*) from checkout_sessions", []);

		test("a trial on a one-time session, a payment method without a customer and prices with different billing intervals each return their own code", async () => {
			const before = await sessionCount();

			const trial = await app.request<Failure>(
				"POST",
				"/checkout/sessions",
				sessionBody("PAYMENT", [oneTime.id], {
					customer_email: "wanjiru@example.co.ke",
					trial_period_days: 7,
				}),
			);
			const noCustomer = await app.request<Failure>(
				"POST",
				"/checkout/sessions",
				sessionBody("PAYMENT", [oneTime.id], {
					customer_email: "wanjiru@example.co.ke",
					payment_method_id: `pm_${crypto.randomUUID()}`,
				}),
			);
			const intervals = await app.request<Failure>(
				"POST",
				"/checkout/sessions",
				sessionBody("SUBSCRIPTION", [monthly.id, yearly.id], {
					customer_email: "wanjiru@example.co.ke",
				}),
			);

			expect({
				trial: [trial.status, trial.json.error.code],
				noCustomer: [noCustomer.status, noCustomer.json.error.code],
				intervals: [intervals.status, intervals.json.error.code],
			}).toEqual({
				trial: [400, "CHECKOUT_SESSION_TRIAL_NOT_ALLOWED"],
				noCustomer: [400, "CHECKOUT_SESSION_CUSTOMER_REQUIRED"],
				intervals: [400, "PRICE_BILLING_INTERVAL_MISMATCH"],
			});
			expect(await sessionCount()).toBe(before);
		}, 120_000);

		test("a subscription session whose price was archived returns 400 PRICE_NOT_ACTIVE and leaves no subscription, no invoice, no payment and no M-PESA prompt", async () => {
			const clock = await app.clock("unstartable subscription");
			const customer = await app.customer(clock.id, "254708000011");
			const price = await newMonthlyPrice();
			const session = await created<Session>(
				"/checkout/sessions",
				sessionBody("SUBSCRIPTION", [price.id], { customer_id: customer.id }),
			);

			const archived = await app.request("DELETE", `/prices/${price.id}`);
			expect(archived.status, JSON.stringify(archived.json)).toBe(200);

			const customerId = customer.id.replace(/^cus_/, "");
			const rows = async () => ({
				subscriptions: await count(
					app,
					"select count(*) from subscriptions where customer_id = $1",
					[customerId],
				),
				invoices: await count(
					app,
					"select count(*) from invoices where customer_id = $1",
					[customerId],
				),
				openInvoices: await count(
					app,
					"select count(*) from invoices where customer_id = $1 and status = 'OPEN'",
					[customerId],
				),
				paymentIntents: await count(
					app,
					"select count(*) from payment_intents where customer_id = $1",
					[customerId],
				),
			});
			const promptLog = async () => {
				const { rows: clocks } = await app.database.pool.query<{
					simulated_results: JsonObject;
				}>("select simulated_results from test_clocks where id = $1", [
					clock.id.replace(/^clock_/, ""),
				]);
				return clocks[0]?.simulated_results;
			};
			expect(await promptLog()).toEqual({});

			const refused = await app.request<Failure>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: "0708000011" },
			);
			expect({
				status: refused.status,
				code: refused.json.error?.code,
			}).toEqual({ status: 400, code: "PRICE_NOT_ACTIVE" });

			expect(await rows()).toEqual({
				subscriptions: 0,
				invoices: 0,
				openInvoices: 0,
				paymentIntents: 0,
			});
			expect(await promptLog()).toEqual({});
			expect(app.safaricomCalls()).toHaveLength(0);

			const after = await app.request<Session>(
				"GET",
				`/checkout/sessions/${session.id}`,
			);
			expect({
				status: after.json.status,
				subscription_id: after.json.subscription_id,
				payment_intent_id: after.json.payment_intent_id,
			}).toEqual({
				status: "OPEN",
				subscription_id: null,
				payment_intent_id: null,
			});
		}, 120_000);
	},
);
