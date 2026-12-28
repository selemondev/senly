import { CheckoutSessionStatus, Currency, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import type {
	JsonObject,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const PHONE = "254708000001";
const UNIT_AMOUNT = 50_000;
const DISCOUNT_VALUE = 10_000;

type Session = { id: string; public_token: string };
type PublicSession = { amount_discount: number; amount_total: number };
type ErrorBody = { error: { code: string; message: string } };

describe.skipIf(skip !== null)(
	"a promotion code applied while a subscription checkout payment starts (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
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

		const openSession = async () => {
			seq += 1;
			const clock = await app.clock(`promo race ${seq}`, START);
			const customer = await app.customer(clock.id, PHONE);
			const product = await created<{ id: string }>("/products", {
				name: `Studio plan ${seq}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: UNIT_AMOUNT,
				currency: Currency.KES,
				type: "RECURRING",
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			const code = `SAVE${seq}${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
			const discount = await created<{ id: string }>("/discounts", {
				code,
				type: "FIXED_AMOUNT",
				amount_off: DISCOUNT_VALUE,
				currency: Currency.KES,
				duration: "FOREVER",
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
			});
			const session = await created<Session>("/checkout/sessions", {
				mode: "SUBSCRIPTION",
				customer_id: customer.id,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: price.id, quantity: 1 }],
				checkout: { base_url: "https://shop.example.co.ke" },
				allow_promotion_codes: true,
			});
			return { customer, session, code, discount };
		};

		const pay = (token: string) =>
			app.request<Partial<ErrorBody>>(
				"POST",
				`/checkout/sessions/public/${token}/pay`,
				{ phone_number: PHONE },
			);

		const publicSession = async (token: string) =>
			(
				await app.request<PublicSession>(
					"GET",
					`/checkout/sessions/public/${token}`,
				)
			).json;

		const applyCodeWhenSubscriptionStarts = (token: string, code: string) => {
			const internal = app.context.internalAdapter;
			const original = internal.createSubscription;
			const applied: number[] = [];
			internal.createSubscription = async (...args) => {
				internal.createSubscription = original;
				const response = await app.request(
					"POST",
					`/checkout/sessions/public/${token}/discount`,
					{ code },
				);
				applied.push(response.status);
				return original(...args);
			};
			return {
				applied,
				restore: () => {
					internal.createSubscription = original;
				},
			};
		};

		const rows = async <T extends Record<string, unknown>>(
			sql: string,
			params: unknown[],
		) => (await app.database.pool.query<T>(sql, params)).rows;

		it("answers 409 CHECKOUT_SESSION_CHANGED with no subscription and no prompt, then charges the new total with a subscription that carries the session's code", async () => {
			const { customer, session, code, discount } = await openSession();
			const race = applyCodeWhenSubscriptionStarts(session.public_token, code);

			const first = await pay(session.public_token).finally(race.restore);

			const afterRefusal = {
				applied: race.applied,
				status: first.status,
				code: first.json.error?.code,
				subscriptions: await rows(
					"select id from subscriptions where customer_id = $1",
					[stripPrefix(customer.id)],
				),
				intents: await rows(
					"select id from payment_intents where metadata->>'checkout_session_id' = $1",
					[session.id],
				),
				session: (
					await rows<{
						discount_id: string | null;
						subscription_id: string | null;
						payment_intent_id: string | null;
					}>(
						"select discount_id, subscription_id, payment_intent_id from checkout_sessions where id = $1",
						[stripPrefix(session.id)],
					)
				)[0],
			};
			expect(afterRefusal).toEqual({
				applied: [200],
				status: 409,
				code: "CHECKOUT_SESSION_CHANGED",
				subscriptions: [],
				intents: [],
				session: {
					discount_id: stripPrefix(discount.id),
					subscription_id: null,
					payment_intent_id: null,
				},
			});

			const view = await publicSession(session.public_token);
			expect({
				discount: view.amount_discount,
				total: view.amount_total,
			}).toEqual({
				discount: DISCOUNT_VALUE,
				total: UNIT_AMOUNT - DISCOUNT_VALUE,
			});

			const second = await pay(session.public_token);
			expect(second.status, JSON.stringify(second.json)).toBe(202);

			await app.waitFor(
				() =>
					app.request<{ status: string }>(
						"GET",
						`/checkout/sessions/${session.id}`,
					),
				(result) => result.json.status === CheckoutSessionStatus.COMPLETE,
			);
			const settled = {
				subscriptions: await rows<{
					discount_id: string | null;
				}>("select discount_id from subscriptions where customer_id = $1", [
					stripPrefix(customer.id),
				]),
				intents: await rows<{ amount: number; status: string }>(
					"select amount, status from payment_intents where metadata->>'checkout_session_id' = $1 order by created_at",
					[session.id],
				),
				invoices: await rows<{ total: number; status: string }>(
					"select total, status from invoices where customer_id = $1 order by created_at",
					[stripPrefix(customer.id)],
				),
				prompts: await rows<{
					amount: number;
					currency: string;
					status: string;
				}>(
					"select amount, currency, status from payment_attempts where flow = 'PUSH_PROMPT' order by created_at",
					[],
				),
			};
			expect(settled).toEqual({
				subscriptions: [{ discount_id: stripPrefix(discount.id) }],
				intents: [
					{ amount: view.amount_total, status: "CANCELED" },
					{ amount: view.amount_total, status: "SUCCEEDED" },
				],
				invoices: [{ total: view.amount_total, status: "PAID" }],
				prompts: [
					{
						amount: view.amount_total,
						currency: Currency.KES,
						status: "SUCCEEDED",
					},
				],
			});
		}, 180_000);
	},
);
