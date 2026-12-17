import {
	CheckoutSessionStatus,
	Currency,
	PaymentIntentStatus,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import type { PaymentCallbackJobData } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type {
	JsonObject,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const PRICE = 150_000;
const PRICE_WITH_VAT = 174_000;
const SUCCESS_PHONE = "254708000001";
const NO_RESPONSE_PHONE = "254708000003";
const CANCEL_PHONE = "254708000004";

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
	provider_transaction_id: string | null;
};
type RefundRow = { amount: number; status: string };

describe.skipIf(unavailable !== null)(
	"checkout sessions when something changes before or after the payment (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp({
				env: {
					DARAJA_INITIATOR_NAME: "testapi",
					DARAJA_SECURITY_CREDENTIAL: "credential",
				},
			});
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
			mode = "PAYMENT",
			tax,
			discountId,
		}: {
			mode?: "PAYMENT" | "SUBSCRIPTION";
			tax?: number;
			discountId?: string;
		} = {}) => {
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
			if (tax !== undefined) productBody.tax = tax;
			const product = await created<{ id: string }>("/products", productBody);
			const price = await created<{ id: string }>(
				"/prices",
				mode === "PAYMENT"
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
						},
			);
			const sessionBody: JsonObject = {
				mode,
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
					`select pi.id, pi.status, pi.amount, a.provider_reference as provider_transaction_id from payment_intents pi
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

		const waitForFailedPayment = (token: string) =>
			app.waitFor(
				() => publicSession(token),
				(row) =>
					row.payment?.status === PaymentIntentStatus.FAILED ||
					row.payment?.status === PaymentIntentStatus.CANCELED,
			);

		const succeed = (intent: IntentRow): PaymentCallbackJobData => ({
			provider: "DARAJA",
			provider_account_id: "600000",
			payment_intent_id: stripPrefix(intent.id),
			provider_transaction_id:
				intent.provider_transaction_id ?? `ws_CO_late_${intent.id}`,
			provider_event_id: `EVT_late_${intent.id}`,
			provider_event_payload_hash: `hash_late_${intent.id}`,
			result_code: 0,
			result_description: "The service request is processed successfully.",
			amount: intent.amount,
		});

		const deliverSuccess = (intent: IntentRow) =>
			handlePaymentCallbackDurable(
				succeed(intent),
				app.context,
				app.context.internalAdapter,
				app.context.adapter,
				DEFAULT_VERSION,
			);

		const expireSession = async (id: string) => {
			const expired = await app.request<Session>(
				"POST",
				`/checkout/sessions/${id}/expire`,
			);
			expect(expired.status, JSON.stringify(expired.json)).toBe(200);
		};

		const pushesOn = async (clockId: string) => {
			const { rows } = await app.database.pool.query<{
				simulated_results: JsonObject | null;
			}>("select simulated_results from test_clocks where id = $1", [
				stripPrefix(clockId),
			]);
			return Object.keys(rows[0]?.simulated_results ?? {}).length;
		};

		const deliverFailedFirstAttempt = async () => {
			const opened = await openSession();
			const first = await pay(opened.session.public_token, CANCEL_PHONE);
			expect(first.status, JSON.stringify(first.json)).toBe(202);
			await waitForFailedPayment(opened.session.public_token);
			return opened;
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
			seq += 1;
			const clock = await app.clock(`archived trial ${seq}`, START);
			const customer = await app.customer(
				clock.id,
				`25471300${String(seq).padStart(4, "0")}`,
			);
			const product = await created<{ id: string }>("/products", {
				name: `Trial ${seq}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: PRICE,
				currency: Currency.KES,
				type: "RECURRING",
				billing_interval: "MONTH",
				billing_interval_count: 1,
				trial_period_days: 14,
			});
			const session = await created<Session>("/checkout/sessions", {
				mode: "SUBSCRIPTION",
				customer_id: customer.id,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: price.id, quantity: 1 }],
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			const before = (await publicSession(session.public_token)).amount_total;
			const archived = await app.request("DELETE", `/prices/${price.id}`);
			expect(archived.status, JSON.stringify(archived.json)).toBe(200);

			const after = (await publicSession(session.public_token)).amount_total;

			expect({ before, after }).toEqual({ before: 0, after: 0 });
		}, 120_000);

		it("refunds a one-time KES 1,500 payment that succeeds after its session expired, in full and once", async () => {
			const { session } = await deliverFailedFirstAttempt();
			await expireSession(session.id);
			const [intent] = await intentsOf(session.id);
			if (!intent) throw new Error("the payment attempt made no intent");

			await deliverSuccess(intent);
			await deliverSuccess(intent);

			expect((await privateSession(session.id)).status).toBe(
				CheckoutSessionStatus.EXPIRED,
			);
			expect(intent.amount).toBe(PRICE);
			expect((await intentsOf(session.id))[0]?.status).toBe(
				PaymentIntentStatus.SUCCEEDED,
			);
			expect(await refundsOf(intent.id)).toEqual([
				{ amount: PRICE, status: expect.any(String) },
			]);
		}, 180_000);

		it("refunds KES 1,500 or creates the subscription when a subscription payment succeeds after its session expired", async () => {
			const { session } = await openSession({ mode: "SUBSCRIPTION" });
			const first = await pay(session.public_token, CANCEL_PHONE);
			expect(first.status, JSON.stringify(first.json)).toBe(202);
			await waitForFailedPayment(session.public_token);
			await expireSession(session.id);
			const [intent] = await intentsOf(session.id);
			if (!intent) throw new Error("the payment attempt made no intent");
			const { subscription_id } = await privateSession(session.id);

			await deliverSuccess(intent);

			const refunds = await refundsOf(intent.id);
			const subscription = subscription_id
				? (
						await app.request<{ status: string }>(
							"GET",
							`/subscriptions/${subscription_id}`,
						)
					).json.status
				: null;
			const moneyReturned =
				refunds.length === 1 && refunds[0]?.amount === PRICE;
			const delivered = subscription === "ACTIVE";
			expect(
				moneyReturned || delivered,
				`refunds: ${JSON.stringify(refunds)}, subscription: ${subscription}`,
			).toBe(true);
		}, 180_000);

		it("completes the session and keeps the KES 1,500 when a payment succeeds after the expiry time but before the expiry job runs, with no refund", async () => {
			const { session } = await openSession();
			const prompt = await pay(session.public_token, NO_RESPONSE_PHONE);
			expect(prompt.status, JSON.stringify(prompt.json)).toBe(202);
			const [intent] = await app.waitFor(
				() => intentsOf(session.id),
				(rows) => rows.length === 1 && rows[0]?.provider_transaction_id != null,
			);
			if (!intent) throw new Error("the payment attempt made no intent");
			await app.database.pool.query(
				"update checkout_sessions set expires_at = $2 where id = $1",
				[stripPrefix(session.id), new Date(START.getTime() - 60_000)],
			);

			await deliverSuccess(intent);
			await deliverSuccess(intent);

			expect((await privateSession(session.id)).status).toBe(
				CheckoutSessionStatus.COMPLETE,
			);
			expect((await intentsOf(session.id))[0]?.status).toBe(
				PaymentIntentStatus.SUCCEEDED,
			);
			expect(await refundsOf(intent.id)).toEqual([]);
		}, 180_000);

		it("asks for KES 1,500 after a tax change from 16% to 0% and keeps one payment when the old KES 1,740 prompt is paid late", async () => {
			const { product, session } = await (async () => {
				const opened = await openSession({ tax: 16 });
				const first = await pay(opened.session.public_token, CANCEL_PHONE);
				expect(first.status, JSON.stringify(first.json)).toBe(202);
				await waitForFailedPayment(opened.session.public_token);
				return opened;
			})();
			const [stale] = await intentsOf(session.id);
			expect(stale?.amount).toBe(PRICE_WITH_VAT);

			await app.database.pool.query(
				"update products set tax = 0, tax_basis_points = 0 where id = $1",
				[stripPrefix(product.id)],
			);

			const second = await pay(session.public_token, SUCCESS_PHONE);
			expect(second.status, JSON.stringify(second.json)).toBe(202);
			await app.waitFor(
				() => publicSession(session.public_token),
				(row) => row.status === CheckoutSessionStatus.COMPLETE,
			);
			const intents = await intentsOf(session.id);
			expect(intents.map((intent) => intent.amount)).toEqual([
				PRICE_WITH_VAT,
				PRICE,
			]);
			if (!stale) throw new Error("the first attempt made no intent");

			await deliverSuccess(stale);

			const settled = await Promise.all(
				(await intentsOf(session.id)).map(async (intent) => ({
					amount: intent.amount,
					status: intent.status,
					refunds: (await refundsOf(intent.id)).map((refund) => refund.amount),
				})),
			);
			const kept = settled.filter(
				(intent) =>
					intent.status === PaymentIntentStatus.SUCCEEDED &&
					intent.refunds.length === 0,
			);
			expect(kept).toEqual([
				{ amount: PRICE, status: "SUCCEEDED", refunds: [] },
			]);
			expect(settled[0]?.refunds).toEqual([PRICE_WITH_VAT]);
		}, 240_000);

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
