import {
	CheckoutSessionStatus,
	Currency,
	PaymentIntentStatus,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import type {
	JsonObject,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import { testClockUnavailable } from "@/test-support/test-clock-harness";

import { createClockBillingApp } from "../subscriptions/clock-prompts";

const unavailable = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const PRICE = 150_000;
const SUCCESS_PHONE = "254708000001";

type Session = {
	id: string;
	status: string;
	public_token: string;
	subscription_id: string | null;
	payment_intent_id: string | null;
};
type PublicSession = {
	status: string;
	amount_total: number;
	payment: { status: string } | null;
};
type ErrorBody = { error?: { code: string } };
type PayResponse = ErrorBody & { status?: string };
type IntentRow = {
	id: string;
	status: string;
	amount: number;
	attempt_id: string | null;
};
type RefundRow = { amount: number; status: string };

describe.skipIf(unavailable !== null)(
	"checkout sessions when something changes before or after the payment (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createClockBillingApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T extends { id: string }>(
			path: string,
			body: JsonObject,
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		const openSession = async ({
			discountId,
			trial,
		}: { discountId?: string; trial?: number } = {}) => {
			seq += 1;
			const n = seq;
			const clock = await app.clock(`checkout change ${n}`, START);
			const customer = await app.customer(
				clock.id,
				`25471300${String(n).padStart(4, "0")}`,
			);
			const productBody: JsonObject = {
				name: `Pro ${n}`,
				type: Product.SERVICE,
			};

			const product = await created<{ id: string }>("/products", productBody);
			const price = await created<{ id: string }>(
				"/prices",
				trial === undefined
					? {
							product_id: product.id,
							unit_amount: PRICE,
							currency: Currency.KES,
							type: "ONE_TIME",
						}
					: {
							product_id: product.id,
							unit_amount: PRICE,
							currency: Currency.KES,
							type: "RECURRING",
							billing_interval: "MONTH",
							billing_interval_count: 1,
							trial_period_days: trial,
						},
			);
			const sessionBody: JsonObject = {
				mode: trial === undefined ? "PAYMENT" : "SUBSCRIPTION",
				customer_id: customer.id,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: price.id, quantity: 1 }],
				checkout: { base_url: "https://shop.example.co.ke" },
			};
			if (discountId) sessionBody.discounts = [{ discount_id: discountId }];
			const session = await created<Session>("/checkout/sessions", sessionBody);
			return { clock, customer, product, price, session };
		};

		const pay = (token: string, phone: string) =>
			app.request<PayResponse>(
				"POST",
				`/checkout/sessions/public/${token}/pay`,
				{ phone_number: phone },
			);

		const publicSession = async (token: string) =>
			(
				await app.request<PublicSession>(
					"GET",
					`/checkout/sessions/public/${token}`,
				)
			).json;

		const privateSession = async (id: string) =>
			(await app.request<Session>("GET", `/checkout/sessions/${id}`)).json;

		const intentsOf = async (sessionId: string) =>
			(
				await app.database.pool.query<IntentRow>(
					`select pi.id, pi.status, pi.amount, a.id as attempt_id from payment_intents pi
					  left join payment_attempts a on a.id = pi.latest_attempt_id
					  where pi.metadata->>'checkout_session_id' = $1 order by pi.created_at`,
					[sessionId],
				)
			).rows;

		const refundsOf = async (intentId: string) =>
			(
				await app.database.pool.query<RefundRow>(
					"select amount, status from refunds where payment_intent_id = $1",
					[stripPrefix(intentId)],
				)
			).rows;

		const pushesOn = async (clockId: string) => {
			const { rows } = await app.database.pool.query<{
				simulated_results: JsonObject | null;
			}>("select simulated_results from test_clocks where id = $1", [
				stripPrefix(clockId),
			]);
			return Object.keys(rows[0]?.simulated_results ?? {}).length;
		};

		it("refuses to pay a session whose price was archived and sends no prompt", async () => {
			const { clock, price, session } = await openSession();
			const archived = await app.request("DELETE", `/prices/${price.id}`);
			expect(archived.status, JSON.stringify(archived.json)).toBe(200);

			const paid = await pay(session.public_token, SUCCESS_PHONE);

			expect({
				refused: paid.status >= 400 && paid.status < 500,
				status: paid.status,
				code: paid.json.error?.code,
				intents: await intentsOf(session.id),
				prompts: await pushesOn(clock.id),
				session: (await privateSession(session.id)).status,
			}).toEqual({
				refused: true,
				status: 400,
				code: "PRICE_NOT_ACTIVE",
				intents: [],
				prompts: 0,
				session: CheckoutSessionStatus.OPEN,
			});
		}, 120_000);

		it("keeps a price's 14-day trial in a subscription session's total after the price is archived", async () => {
			const { price, session } = await openSession({ trial: 14 });
			const before = (await publicSession(session.public_token)).amount_total;
			const archived = await app.request("DELETE", `/prices/${price.id}`);
			expect(archived.status, JSON.stringify(archived.json)).toBe(200);

			const after = (await publicSession(session.public_token)).amount_total;

			expect({ before, after }).toEqual({ before: 0, after: 0 });
		}, 120_000);

		it("completes the session and keeps the KES 1,500 when a payment succeeds after the expiry time but before the expiry job runs, with no refund", async () => {
			const { session, clock } = await openSession();
			const port = app.context.paymentRegistry.adapter(
				"daraja",
				clock.id,
			).collect;
			if (!port?.query) throw new Error("Missing simulated payment query");
			const query = port.query;
			const expiresAt = new Date(START.getTime() - 60_000);
			const expire = vi
				.spyOn(port, "query")
				.mockImplementationOnce(async (input, signal) => {
					await app.database.pool.query(
						"update checkout_sessions set expires_at = $2 where id = $1",
						[stripPrefix(session.id), expiresAt],
					);
					return query(input, signal);
				});
			try {
				const prompt = await pay(session.public_token, SUCCESS_PHONE);
				expect(prompt.status, JSON.stringify(prompt.json)).toBe(202);
				await app.waitFor(
					() => publicSession(session.public_token),
					(row) => row.status === CheckoutSessionStatus.COMPLETE,
				);
			} finally {
				expire.mockRestore();
			}
			const [intent] = await intentsOf(session.id);
			if (!intent?.attempt_id) throw new Error("the payment made no attempt");
			expect(intent.amount).toBe(PRICE);
			const { rows } = await app.database.pool.query<{ expires_at: Date }>(
				"select expires_at from checkout_sessions where id=$1",
				[stripPrefix(session.id)],
			);
			expect(rows[0]?.expires_at).toEqual(expiresAt);
			const { context } = app;
			await handleAttemptCheck(
				{ attempt_id: intent.attempt_id, network: "mpesa" },
				{
					context,
					adapter: context.adapter,
					internalAdapter: context.internalAdapter,
					apiVersion: context.options.version,
					queues: context.internalQueues,
				},
			);
			expect((await privateSession(session.id)).status).toBe(
				CheckoutSessionStatus.COMPLETE,
			);
			expect((await intentsOf(session.id))[0]?.status).toBe(
				PaymentIntentStatus.SUCCEEDED,
			);
			expect(await refundsOf(intent.id)).toEqual([]);
		}, 180_000);

		it("completes one of two sessions that use a 100%-off code limited to 1 use at the same time and refuses the other", async () => {
			const discount = await created<{ id: string }>("/discounts", {
				code: `FREE${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
				type: "PERCENTAGE",
				percent_off: 100,
				duration: "ONCE",
				minimum_amount: 0,
				maximum_discount_amount: 0,
				max_uses: 1,
				max_uses_per_customer: 1,
				applies_to_all_products: true,
				applies_to_all_prices: true,
			});
			const [one, other] = await Promise.all([
				openSession({ discountId: discount.id }),
				openSession({ discountId: discount.id }),
			]);

			const results = await Promise.all([
				pay(one.session.public_token, SUCCESS_PHONE),
				pay(other.session.public_token, SUCCESS_PHONE),
			]);

			const outcomes = results.map((result) =>
				result.status === 200
					? `${result.status}:${String(result.json.status)}`
					: `${result.status}:${result.json.error?.code}`,
			);
			expect(outcomes.sort()).toEqual([
				"200:not_required",
				"422:DISCOUNT_NOT_APPLICABLE",
			]);
			const states = await Promise.all(
				[one, other].map(
					async ({ session }) => (await privateSession(session.id)).status,
				),
			);
			expect(states.sort()).toEqual([
				CheckoutSessionStatus.COMPLETE,
				CheckoutSessionStatus.OPEN,
			]);
			const { rows } = await app.database.pool.query<{ n: string }>(
				"select count(*) as n from discount_redemptions where discount_id = $1",
				[stripPrefix(discount.id)],
			);
			expect(Number(rows[0]?.n)).toBe(1);
		}, 180_000);
	},
);
