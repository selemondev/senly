import {
	CheckoutSessionStatus,
	Currency,
	PaymentIntentStatus,
	Product,
	RefundStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import { refundPaymentForExpiredCheckoutSession } from "@/core/invoices/settle-invoice";
import { postPaymentCapture } from "@/core/payments/capture";
import type { PaymentProviderAdapter } from "@/core/payments/contract";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { postSettledRefund } from "@/core/payments/refund-ledger";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import { handleRefundResult } from "@/core/queue/workers/refunds";
import type { PaymentCallbackJobData } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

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

const REFUND_PORT = {
	DARAJA_INITIATOR_NAME: "testapi",
	DARAJA_SECURITY_CREDENTIAL: "credential",
};
const NO_REFUND_PORT = {
	DARAJA_INITIATOR_NAME: undefined,
	DARAJA_SECURITY_CREDENTIAL: undefined,
	DARAJA_INITIATOR_PASSWORD: undefined,
};

let seq = 0;

describe.skipIf(unavailable !== null).each([
	{ port: "an M-PESA refund port", env: REFUND_PORT, refunds: true },
	{ port: "no M-PESA refund port", env: NO_REFUND_PORT, refunds: false },
])(
	"a late M-PESA success on a checkout with 16 percent VAT that moved on, with $port (real PostgreSQL + Redis + worker)",
	({ env, refunds }) => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp({ env });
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

		const deliverCallbackTwice = async (
			intent: IntentRow,
			context = app.context,
		) => {
			const callback: PaymentCallbackJobData = {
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
			};
			for (let delivery = 0; delivery < 2; delivery += 1) {
				await handlePaymentCallbackDurable(
					callback,
					context,
					app.context.internalAdapter,
					app.context.adapter,
					DEFAULT_VERSION,
				);
			}
		};

		const retryInterruptedAttempt = async (intent: IntentRow) => {
			const daraja = app.context.paymentRegistry.adapter("DARAJA");
			if (!daraja.collect) throw new Error("M-PESA has no collect port");
			const lateSuccess: PaymentProviderAdapter = {
				...daraja,
				collect: {
					...daraja.collect,
					query: async () => ({
						status: "succeeded",
						receipt: `LATE${seq}`,
						amount: BigInt(intent.amount),
						payer: CANCEL_PHONE,
						raw: {},
					}),
				},
			};
			const context = {
				...app.context,
				paymentRegistry: new ProviderRegistry().register(lateSuccess),
			};
			const check = (internalAdapter = app.context.internalAdapter) =>
				handleAttemptCheck(
					{ attempt_id: intent.attempt_id, network: "mpesa" },
					{
						context: { ...context, internalAdapter },
						adapter: app.context.adapter,
						internalAdapter,
						queues: app.context.internalQueues,
						apiVersion: DEFAULT_VERSION,
					},
				);
			await expect(
				check({
					...app.context.internalAdapter,
					findCheckoutSessionByPaymentIntentId: async () => {
						throw new Error("payment committed before checkout");
					},
				}),
			).rejects.toThrow("payment committed before checkout");
			await check();
			await check();
		};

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
				  where account in ('REVENUE', 'VAT_PAYABLE')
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

			await deliverCallbackTwice(declined);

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

			await deliverCallbackTwice(declined);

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
				await handleRefundResult(
					{
						refund_id: refund.id,
						provider: "DARAJA",
						provider_account_id: "600000",
						provider_event_id: `reversal_${refund.id}`,
						provider_event_payload_hash: `hash_reversal_${refund.id}`,
						result_code: 0,
						result_description: "Reversal accepted",
					},
					app.context,
					app.context.internalAdapter,
					app.context.adapter,
					DEFAULT_VERSION,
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

			await deliverCallbackTwice(declined);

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

		it.skipIf(refunds)(
			"adds no PENDING refund when a late callback replays after the credited customer was deleted",
			async () => {
				const { session, declined } = await declinedFirstAttempt();
				await expire(session.id);
				await deliverCallbackTwice(declined);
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

				await deliverCallbackTwice(declined);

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
			},
			180_000,
		);

		it.skipIf(refunds)(
			"refuses a full or partial refund of a payment already returned as customer credit",
			async () => {
				const { session, declined } = await declinedFirstAttempt();
				await expire(session.id);
				await deliverCallbackTwice(declined);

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
			},
			180_000,
		);

		const MERCHANT_REFUND = 100_000;

		const lateSuccessOnExpiredSession = async () => {
			const { session, declined } = await declinedFirstAttempt();
			await expire(session.id);
			await app.database.pool.query(
				"update payment_intents set status = 'SUCCEEDED', completed_at = now() where id = $1",
				[stripPrefix(declined.id)],
			);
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
						providerAccountId: "600000",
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

		it.skipIf(refunds)(
			"credits only the KES 740 a KES 1,000 merchant refund left on the late payment",
			async () => {
				const { returnLate, merchantRefund, returned } =
					await lateSuccessOnExpiredSession();

				expect((await merchantRefund()).status).toBe(201);
				await returnLate();

				expect(await returned()).toEqual({
					refunded: MERCHANT_REFUND,
					credited: [CHARGED - MERCHANT_REFUND],
				});
			},
			180_000,
		);

		it.skipIf(refunds)(
			"returns exactly KES 1,740 when a KES 1,000 merchant refund races the late-payment credit",
			async () => {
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
			},
			300_000,
		);

		it.skipIf(refunds)(
			"sends no automatic refund when M-PESA refunds are configured after the credit and the callback replays",
			async () => {
				const { session, declined } = await declinedFirstAttempt();
				await expire(session.id);
				await deliverCallbackTwice(declined);
				const daraja = app.context.paymentRegistry.adapter("DARAJA");
				const withRefunds: PaymentProviderAdapter = {
					...daraja,
					describe: () => ({ ...daraja.describe(), refunds: "provider" }),
					refund: {
						start: async () => ({
							kind: "started",
							providerRefundReference: "rf_late",
						}),
						query: async () => ({ status: "pending", raw: {} }),
					},
				};

				await deliverCallbackTwice(declined, {
					...app.context,
					paymentRegistry: new ProviderRegistry().register(withRefunds),
				});

				const { refunds: refunded, credits } = await returnedFor(
					declined.id,
					session.customer_id,
				);
				expect({
					refunded,
					credited: credits.map((credit) => credit.amount),
				}).toEqual({ refunded: [], credited: [CHARGED] });
			},
			180_000,
		);

		it.skipIf(refunds)(
			"credits exactly the VAT two settled KES 500 refunds left of the KES 240 captured",
			async () => {
				const { declined, returnLate, merchantRefund, returned } =
					await lateSuccessOnExpiredSession();
				const intent = await app.context.internalAdapter.findPaymentIntentById(
					stripPrefix(declined.id),
				);
				if (!intent) throw new Error("the late payment is gone");
				await postPaymentCapture(
					app.context.adapter,
					app.context.internalAdapter,
					app.context,
					intent,
				);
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
					  where account = 'VAT_PAYABLE'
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
			},
			180_000,
		);
	},
);
