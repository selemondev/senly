import {
	CheckoutSessionStatus,
	Currency,
	PaymentIntentStatus,
	Product,
	RefundStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import { refundPaymentForExpiredCheckoutSession } from "@/core/invoices/settle-invoice";
import { postSettledRefund } from "@/core/payments/refund-ledger";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { JsonObject } from "@/test-support/test-clock-harness";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import { testClockUnavailable } from "@/test-support/test-clock-harness";

import { createClockBillingApp } from "../subscriptions/clock-prompts";

const unavailable = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const PRICE = 150_000;
const VAT = 24_000;
const CHARGED = PRICE + VAT;
const SUCCESS_PHONE = "254708000001";
const CANCEL_PHONE = "254708000004";

type Session = { id: string; public_token: string; customer_id: string };
type PublicSession = { status: string; payment: { status: string } | null };
type IntentRow = {
	id: string;
	amount: number;
	provider_transaction_id: string | null;
	attempt_id: string;
};
type LedgerLeg = {
	source_type: string;
	account: string;
	direction: string;
	amount: number;
};
type Returned = {
	refunds: { amount: number; status: string }[];
	credits: { amount: number; idempotency_key: string }[];
	ledger: { capturedVat: number; revenueLeft: number; vatLeft: number };
	balances: Partial<Record<Currency, number>>;
};

async function simulateLateSuccess(
	app: TestClockApp,
	id: string,
	refunds: boolean,
	interrupt: false | "retry" | "hold" = false,
) {
	const context = app.context;
	const store = context.internalAdapter;
	const intent = await store.findPaymentIntentById(id);
	const attempt = intent?.latest_attempt;
	if (!intent?.test_clock_id || !attempt?.id)
		throw new Error("Missing simulated intent");
	const stored = await store.findPaymentAttempt(attempt.id);
	if (!stored?.provider_reference)
		throw new Error("Missing simulated reference");
	await store.recordSimulatedResult(
		intent.test_clock_id,
		stored.provider_reference,
		"success",
		START,
	);
	const adapter = context.paymentRegistry.adapter(
		stored.provider,
		intent.test_clock_id,
	);
	const original = adapter.describe();
	const mode = vi.spyOn(adapter, "describe").mockReturnValue({
		...original,
		refunds: refunds ? "provider" : "recorded",
	});
	const check = (internalAdapter = store) =>
		handleAttemptCheck(
			{ attempt_id: attempt.id, network: stored.network },
			{
				context,
				adapter: context.adapter,
				internalAdapter,
				queues: context.internalQueues,
				apiVersion: DEFAULT_VERSION,
			},
		);
	try {
		if (interrupt)
			await expect(
				check({
					...store,
					findCheckoutSessionByPaymentIntentId: async () => {
						throw new Error("payment committed before checkout");
					},
				}),
			).rejects.toThrow("payment committed before checkout");
		if (interrupt === "hold") return;
		await check();
		await check();
	} finally {
		mode.mockRestore();
	}
}

let seq = 0;

describe.skipIf(unavailable !== null).each([
	{ port: "an M-PESA refund port", refunds: true },
	{ port: "no M-PESA refund port", refunds: false },
])(
	"a late M-PESA success on a checkout with 16 percent VAT that moved on, with $port (real PostgreSQL + Redis + worker)",
	({ refunds }) => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createClockBillingApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T extends { id: string }>(
			path: string,
			body: Parameters<TestClockApp["request"]>[2],
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		const openSession = async ({ guest = false } = {}) => {
			seq += 1;
			const clock = await app.clock(`late return ${seq}`, START);
			const product = await created("/products", {
				name: `Course ${seq}`,
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await created("/prices", {
				product_id: product.id,
				unit_amount: PRICE,
				currency: Currency.KES,
				type: "ONE_TIME",
			});
			const page = {
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: price.id, quantity: 1 }],
				checkout: { base_url: "https://shop.example.co.ke" },
			};
			if (guest) {
				const link = await created<{ id: string; token: string }>(
					"/payment_links",
					{ ...page, test_clock_id: clock.id },
				);
				const opened = await created<{ id: string }>(
					`/payment_links/public/${link.token}/sessions`,
					{ email: `guest-${seq}@example.co.ke`, name: "Wanjiru Kamau" },
				);
				return (
					await app.request<Session>("GET", `/checkout/sessions/${opened.id}`)
				).json;
			}
			const customer = await app.customer(
				clock.id,
				`25471400${String(seq).padStart(4, "0")}`,
			);
			return created<Session>("/checkout/sessions", {
				...page,
				mode: "PAYMENT",
				customer_id: customer.id,
			});
		};

		const pay = async (token: string, phone: string) => {
			const paid = await app.request(
				"POST",
				`/checkout/sessions/public/${token}/pay`,
				{ phone_number: phone },
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);
		};

		const publicSession = async (token: string) =>
			(
				await app.request<PublicSession>(
					"GET",
					`/checkout/sessions/public/${token}`,
				)
			).json;

		const declinedFirstAttempt = async (options?: { guest?: boolean }) => {
			const session = await openSession(options);
			await pay(session.public_token, CANCEL_PHONE);
			await app.waitFor(
				() => publicSession(session.public_token),
				(row) =>
					row.payment?.status === PaymentIntentStatus.REQUIRES_CONFIRMATION ||
					row.payment?.status === PaymentIntentStatus.FAILED ||
					row.payment?.status === PaymentIntentStatus.CANCELED,
			);
			const {
				rows: [declined],
			} = await app.database.pool.query<IntentRow>(
				`select pi.id, pi.amount, a.provider_reference as provider_transaction_id, a.id as attempt_id
				  from payment_intents pi
				  join payment_attempts a on a.id = pi.latest_attempt_id
				  where pi.metadata->>'checkout_session_id' = $1 order by pi.created_at`,
				[session.id],
			);
			if (!declined) throw new Error("the declined attempt made no intent");
			expect(declined.amount).toBe(CHARGED);
			return { session, declined };
		};

		const expire = async (sessionId: string) => {
			const expired = await app.request<{ status: string }>(
				"POST",
				`/checkout/sessions/${sessionId}/expire`,
			);
			expect(expired.json.status).toBe(CheckoutSessionStatus.EXPIRED);
		};

		const replayLatePayment = (intent: IntentRow, providerRefunds = refunds) =>
			simulateLateSuccess(app, intent.id, providerRefunds);
		const retryInterruptedAttempt = (intent: IntentRow) =>
			simulateLateSuccess(app, intent.id, refunds, "retry");
		const returnedFor = async (
			intentId: string,
			customerId: string,
		): Promise<Returned> => {
			const { rows: refundRows } = await app.database.pool.query<{
				id: string;
				amount: number;
				status: string;
			}>(
				"select id, amount, status from refunds where payment_intent_id = $1",
				[stripPrefix(intentId)],
			);
			const { rows: credits } = await app.database.pool.query<{
				id: string;
				amount: number;
				idempotency_key: string;
			}>(
				"select id, amount, idempotency_key from customer_balance_transactions where payment_intent_id = $1",
				[stripPrefix(intentId)],
			);
			const { rows: legs } = await app.database.pool.query<LedgerLeg>(
				`select source_type, account, direction, amount from ledger_entries
				  where currency='KES' and account in ('REVENUE', 'VAT_PAYABLE')
				    and ((source_type = 'payment_intent' and source_id = $1)
				      or (source_type = 'customer_balance_transaction' and source_id = any($2::text[]))
				      or (source_type = 'refund' and source_id = any($3::text[])))`,
				[
					stripPrefix(intentId),
					credits.map((credit) => credit.id),
					refundRows.map((refund) => refund.id),
				],
			);
			const left = (account: string) =>
				legs
					.filter((leg) => leg.account === account)
					.reduce(
						(sum, leg) =>
							sum + (leg.direction === "CREDIT" ? 1 : -1) * Number(leg.amount),
						0,
					);
			const customer = await app.request<{
				balances?: Returned["balances"];
			}>("GET", `/customers/${customerId}`);
			return {
				refunds: refundRows.map((row) => ({
					amount: Number(row.amount),
					status: row.status,
				})),
				credits: credits.map((credit) => ({
					amount: Number(credit.amount),
					idempotency_key: credit.idempotency_key,
				})),
				ledger: {
					capturedVat: legs
						.filter(
							(leg) =>
								leg.source_type === "payment_intent" &&
								leg.account === "VAT_PAYABLE" &&
								leg.direction === "CREDIT",
						)
						.reduce((sum, leg) => sum + Number(leg.amount), 0),
					revenueLeft: left("REVENUE"),
					vatLeft: left("VAT_PAYABLE"),
				},
				balances: customer.json.balances ?? {},
			};
		};

		const sentRefund = {
			amount: CHARGED,
			status: expect.not.stringMatching(`^${RefundStatus.PENDING}$`),
		};

		const expected = (
			creditKey: string,
			intentId: string,
			capturedVat: number,
		): Returned =>
			refunds
				? {
						refunds: [sentRefund],
						credits: [],
						ledger: {
							capturedVat,
							revenueLeft: CHARGED - capturedVat,
							vatLeft: capturedVat,
						},
						balances: {},
					}
				: {
						refunds: [],
						credits: [
							{
								amount: CHARGED,
								idempotency_key: `${creditKey}:${addPrefix("payment_intents", intentId)}`,
							},
						],
						ledger: { capturedVat, revenueLeft: 0, vatLeft: 0 },
						balances: { [Currency.KES]: CHARGED },
					};

		it(`${refunds ? "refunds" : "credits"} KES 1,740 with its VAT once when the payment succeeds after its session expired`, async () => {
			const { session, declined } = await declinedFirstAttempt();
			await expire(session.id);

			await replayLatePayment(declined);

			expect(await returnedFor(declined.id, session.customer_id)).toEqual(
				expected("expired_checkout", declined.id, VAT),
			);
		}, 180_000);

		it(`${refunds ? "refunds" : "credits"} KES 1,740 with its VAT once when a replaced intent's payment succeeds after the session completed`, async () => {
			const { session, declined } = await declinedFirstAttempt();
			await pay(session.public_token, SUCCESS_PHONE);
			await app.waitFor(
				() => publicSession(session.public_token),
				(row) => row.status === CheckoutSessionStatus.COMPLETE,
			);

			await replayLatePayment(declined);

			expect(await returnedFor(declined.id, session.customer_id)).toEqual(
				expected("superseded_checkout", declined.id, VAT),
			);

			if (refunds) {
				const {
					rows: [refund],
				} = await app.database.pool.query<{ id: string }>(
					"select id from refunds where payment_intent_id = $1",
					[stripPrefix(declined.id)],
				);
				if (!refund) throw new Error("the late payment made no refund");
				await app.waitFor(
					() => app.context.internalAdapter.findRefundById(refund.id),
					(row) => row?.status === "SUCCEEDED",
					5000,
				);
				expect(
					(await returnedFor(declined.id, session.customer_id)).ledger,
				).toEqual({ capturedVat: VAT, revenueLeft: 0, vatLeft: 0 });
			}
		}, 180_000);

		it(`${refunds ? "refunds" : "credits"} KES 1,740 once when the status check finds the payment succeeded after its session expired`, async () => {
			const { session, declined } = await declinedFirstAttempt();
			await expire(session.id);

			await retryInterruptedAttempt(declined);

			expect(await returnedFor(declined.id, session.customer_id)).toEqual(
				expected("expired_checkout", declined.id, VAT),
			);
		}, 180_000);

		it(`${refunds ? "refunds" : "holds a PENDING refund for"} KES 1,740 once when a payment-link guest removed at expiry pays late`, async () => {
			const { session, declined } = await declinedFirstAttempt({
				guest: true,
			});
			await expire(session.id);
			const guest = await app.request<{ deleted?: boolean }>(
				"GET",
				`/customers/${session.customer_id}`,
			);
			expect(guest.status === 404 || guest.json.deleted === true).toBe(true);

			await replayLatePayment(declined);

			const { refunds: guestRefunds, credits } = await returnedFor(
				declined.id,
				session.customer_id,
			);
			expect({ refunds: guestRefunds, credits }).toEqual({
				refunds: [
					refunds
						? sentRefund
						: { amount: CHARGED, status: RefundStatus.PENDING },
				],
				credits: [],
			});
		}, 180_000);

		if (!refunds)
			it("adds no PENDING refund when a late callback replays after the credited customer was deleted", async () => {
				const { session, declined } = await declinedFirstAttempt();
				await expire(session.id);
				await replayLatePayment(declined);
				await created(
					`/customers/${session.customer_id}/balance_transactions`,
					{
						amount: -CHARGED,
						currency: Currency.KES,
						description: "Paid back in cash",
					},
				);
				const deleted = await app.request(
					"DELETE",
					`/customers/${session.customer_id}`,
				);
				expect(deleted.status, JSON.stringify(deleted.json)).toBe(200);

				await replayLatePayment(declined);

				const { refunds: replayRefunds, credits } = await returnedFor(
					declined.id,
					session.customer_id,
				);
				expect({ refunds: replayRefunds, credits }).toEqual({
					refunds: [],
					credits: [
						{
							amount: CHARGED,
							idempotency_key: `expired_checkout:${addPrefix("payment_intents", declined.id)}`,
						},
					],
				});
			}, 180_000);

		if (!refunds)
			it("refuses a full or partial refund of a payment already returned as customer credit", async () => {
				const { session, declined } = await declinedFirstAttempt();
				await expire(session.id);
				await replayLatePayment(declined);

				const paymentIntentId = addPrefix("payment_intents", declined.id);
				const attempts = await Promise.all(
					[
						{ payment_intent_id: paymentIntentId },
						{ payment_intent_id: paymentIntentId, amount: 100_000 },
					].map(async (body) => {
						const refund = await app.request<{ error?: { code: string } }>(
							"POST",
							"/refunds",
							body,
						);
						return [refund.status, refund.json.error?.code];
					}),
				);

				expect(attempts).toEqual([
					[409, "REFUND_AMOUNT_EXCEEDS_PAYMENT"],
					[409, "REFUND_AMOUNT_EXCEEDS_PAYMENT"],
				]);
				expect(
					(await returnedFor(declined.id, session.customer_id)).refunds,
				).toEqual([]);
			}, 180_000);

		const MERCHANT_REFUND = 100_000;

		const lateSuccessOnExpiredSession = async () => {
			const { session, declined } = await declinedFirstAttempt();
			await expire(session.id);
			await simulateLateSuccess(app, declined.id, false, "hold");
			const expired = await app.context.internalAdapter.findCheckoutSessionById(
				stripPrefix(session.id),
			);
			if (!expired) throw new Error("the expired session is gone");
			const returnLate = () =>
				refundPaymentForExpiredCheckoutSession(
					app.context,
					app.context.internalAdapter,
					app.context.adapter,
					expired,
					{
						apiVersion: DEFAULT_VERSION,
						requestId: `late-${session.id}`,
						providerAccountId: "simulation:daraja",
					},
				);
			const merchantRefund = (amount = MERCHANT_REFUND) =>
				app.request<{ id: string; provider: string }>("POST", "/refunds", {
					payment_intent_id: addPrefix("payment_intents", declined.id),
					amount,
				});
			const returned = async () => {
				const { refunds: refunded, credits } = await returnedFor(
					declined.id,
					session.customer_id,
				);
				return {
					refunded: refunded.reduce((sum, refund) => sum + refund.amount, 0),
					credited: credits.map((credit) => credit.amount),
				};
			};
			return { declined, returnLate, merchantRefund, returned };
		};

		if (!refunds)
			it("credits only the KES 740 a KES 1,000 merchant refund left on the late payment", async () => {
				const { returnLate, merchantRefund, returned } =
					await lateSuccessOnExpiredSession();

				expect((await merchantRefund()).status).toBe(201);
				await returnLate();

				expect(await returned()).toEqual({
					refunded: MERCHANT_REFUND,
					credited: [CHARGED - MERCHANT_REFUND],
				});
			}, 180_000);

		if (!refunds)
			it("returns exactly KES 1,740 when a KES 1,000 merchant refund races the late-payment credit", async () => {
				for (let race = 0; race < 5; race += 1) {
					const { returnLate, merchantRefund, returned } =
						await lateSuccessOnExpiredSession();

					const [refund] = await Promise.all([merchantRefund(), returnLate()]);

					const { refunded, credited } = await returned();
					expect({ refund: refund.status, refunded, credited }).toEqual(
						refunded === 0
							? { refund: 409, refunded: 0, credited: [CHARGED] }
							: {
									refund: 201,
									refunded: MERCHANT_REFUND,
									credited: [CHARGED - MERCHANT_REFUND],
								},
					);
				}
			}, 300_000);

		if (!refunds)
			it("sends no automatic refund when M-PESA refunds are configured after the credit and the callback replays", async () => {
				const { session, declined } = await declinedFirstAttempt();
				await expire(session.id);
				await replayLatePayment(declined);
				await replayLatePayment(declined, true);
				const { refunds: refunded, credits } = await returnedFor(
					declined.id,
					session.customer_id,
				);
				expect({
					refunded,
					credited: credits.map((credit) => credit.amount),
				}).toEqual({ refunded: [], credited: [CHARGED] });
			}, 180_000);

		if (!refunds)
			it("credits exactly the VAT two settled KES 500 refunds left of the KES 240 captured", async () => {
				const { declined, returnLate, merchantRefund, returned } =
					await lateSuccessOnExpiredSession();
				const refundIds: string[] = [];
				for (let settled = 0; settled < 2; settled += 1) {
					const refund = await merchantRefund(50_000);
					expect(refund.status, JSON.stringify(refund.json)).toBe(201);
					await app.database.pool.query(
						"update refunds set status = 'SUCCEEDED', succeeded_at = now() where id = $1",
						[stripPrefix(refund.json.id)],
					);
					await postSettledRefund(
						app.context.adapter,
						app.context.internalAdapter,
						{
							id: refund.json.id,
							amount: 50_000,
							currency: Currency.KES,
							provider: refund.json.provider,
							payment_intent_id: stripPrefix(declined.id),
						},
						0,
					);
					refundIds.push(stripPrefix(refund.json.id));
				}

				await returnLate();

				const { rows: vat } = await app.database.pool.query<{
					source_type: string;
					direction: string;
					amount: number;
				}>(
					`select source_type, direction, amount from ledger_entries
					  where currency='KES' and account = 'VAT_PAYABLE'
					    and ((source_type = 'payment_intent' and source_id = $1)
					      or (source_type = 'refund' and source_id = any($2::text[]))
					      or (source_type = 'customer_balance_transaction' and source_id in (
					        select id::text from customer_balance_transactions where payment_intent_id = $3)))`,
					[stripPrefix(declined.id), refundIds, stripPrefix(declined.id)],
				);
				const vatBy = (sourceType: string, direction: string) =>
					vat
						.filter(
							(leg) =>
								leg.source_type === sourceType && leg.direction === direction,
						)
						.reduce((sum, leg) => sum + Number(leg.amount), 0);
				expect({
					returned: await returned(),
					captured: vatBy("payment_intent", "CREDIT"),
					returnedVat:
						vatBy("refund", "DEBIT") +
						vatBy("customer_balance_transaction", "DEBIT"),
				}).toEqual({
					returned: { refunded: 100_000, credited: [CHARGED - 100_000] },
					captured: VAT,
					returnedVat: VAT,
				});
			}, 180_000);
	},
);

describe.skipIf(unavailable !== null)(
	"late payments after checkout changes",
	() => {
		const PRICE_WITH_VAT = 174_000;

		type Session = {
			id: string;
			status: string;
			public_token: string;
			currency: string;
			subscription_id: string | null;
			payment_intent_id: string | null;
		};
		type PublicSession = {
			status: string;
			currency: string;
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
			mode = "PAYMENT",
			tax,
			kesAmount = PRICE,
			usdAmount,
		}: {
			mode?: "PAYMENT" | "SUBSCRIPTION";
			tax?: number;
			kesAmount?: number;
			usdAmount?: number;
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
			const priceBody: JsonObject = {
				product_id: product.id,
				unit_amount: kesAmount,
				currency: Currency.KES,
				type: mode === "PAYMENT" ? "ONE_TIME" : "RECURRING",
			};
			if (mode === "SUBSCRIPTION") {
				priceBody.billing_interval = "MONTH";
				priceBody.billing_interval_count = 1;
			}
			if (usdAmount !== undefined)
				priceBody.currency_options = { USD: { unit_amount: usdAmount } };
			const price = await created<{ id: string }>("/prices", priceBody);
			const sessionBody: JsonObject = {
				mode,
				customer_id: customer.id,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: price.id, quantity: 1 }],
				checkout: { base_url: "https://shop.example.co.ke" },
			};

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
					  join payment_attempts a on a.id = pi.latest_attempt_id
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
					row.payment?.status === PaymentIntentStatus.REQUIRES_CONFIRMATION ||
					row.payment?.status === PaymentIntentStatus.FAILED ||
					row.payment?.status === PaymentIntentStatus.CANCELED,
			);

		const deliverSuccess = (intent: IntentRow) =>
			simulateLateSuccess(app, intent.id, true);
		const expireSession = async (id: string) => {
			const expired = await app.request<Session>(
				"POST",
				`/checkout/sessions/${id}/expire`,
			);
			expect(expired.status, JSON.stringify(expired.json)).toBe(200);
		};

		const deliverFailedFirstAttempt = async () => {
			const opened = await openSession();
			const first = await pay(opened.session.public_token, CANCEL_PHONE);
			expect(first.status, JSON.stringify(first.json)).toBe(202);
			await waitForFailedPayment(opened.session.public_token);
			return opened;
		};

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

		it.each([false, true])(
			"after a switch to USD, Paybill cannot claim a prompt and its late KES payment returns once, provider refund = %s",
			async (providerRefunds) => {
				const { session, customer, clock } = await openSession({
					kesAmount: 100000,
					usdAmount: 775,
				});
				const first = await pay(session.public_token, CANCEL_PHONE);
				expect(first.status).toBe(202);
				await waitForFailedPayment(session.public_token);
				const [intent] = await intentsOf(session.id);
				if (!intent) throw new Error("Missing first payment");
				const switched = await app.request<PublicSession>(
					"POST",
					`/checkout/sessions/public/${session.public_token}/currency`,
					{ currency: "USD" },
				);
				expect(switched.status, JSON.stringify(switched.json)).toBe(200);
				const unmatched = await app.senly.testClocks.simulateTransfer({
					id: clock.id,
					network: "mpesa",
					payer: SUCCESS_PHONE,
					amount: 100000,
					account: intent.id,
				});
				expect(unmatched).toMatchObject({
					matched: false,
					accepted: false,
					provider_code: "C2B00012",
					invoice_id: null,
				});
				await simulateLateSuccess(app, intent.id, providerRefunds);
				expect(await publicSession(session.public_token)).toMatchObject({
					currency: "USD",
					status: "OPEN",
				});
				const credits = await app.database.pool.query(
					"select currency,amount from customer_balance_transactions where payment_intent_id=$1 and customer_id=$2",
					[stripPrefix(intent.id), stripPrefix(customer.id)],
				);
				const refunds = await app.database.pool.query(
					"select currency,amount from refunds where payment_intent_id=$1",
					[stripPrefix(intent.id)],
				);
				const returned = [{ currency: "KES", amount: 100000 }];
				expect(credits.rows).toEqual(providerRefunds ? [] : returned);
				expect(refunds.rows).toEqual(providerRefunds ? returned : []);
				expect(await app.ledgerBalanced()).toBe(true);
			},
		);
	},
);
