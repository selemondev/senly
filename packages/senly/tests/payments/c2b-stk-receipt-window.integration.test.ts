import { CollectionMethod, Currency } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { recoverPulledC2BTransaction } from "@/core/api/routes/providers/daraja-c2b";
import { stripPrefix } from "@/core/db/utils";
import { creditPaymentReceipt } from "@/core/payments/credit-payment-receipt";
import { stkAccountReference } from "@/core/payments/stk-receipt";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const MINUTE_MS = 60_000;

describe.skipIf(skip !== null)(
	"Paybill receipts of STK payments (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			stubDarajaCollectEnv();
			// SAFETY: the C2B settle and receipt paths read only these PaymentContext fields.
			context = {
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				secret: "c2b-test-instance-secret-0123456789",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: createTestPaymentRegistry(),
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				requestId: "req_c2b_stk_window",
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		let seq = 0;
		const seedPaidStkPayment = async (input: {
			receipt: string;
			amount: number;
			paidAtMs: number;
			intentCreatedAtMs: number;
		}) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `c2b-stk-window-${Date.now()}-${seq}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: input.amount,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoice.id,
			});
			const intentId = stripPrefix(intent.id);
			const checkoutRequestId = `ws_CO_${intentId}`;
			await kit.pool.query(
				`update payment_intents
				   set status = 'SUCCEEDED', created_at = $2, completed_at = $3, updated_at = $3
				 where id = $1`,
				[intentId, new Date(input.intentCreatedAtMs), new Date(input.paidAtMs)],
			);
			await kit.internalAdapter.updatePaymentIntent(intentId, {
				provider_transaction_id: checkoutRequestId,
				provider_metadata: {
					merchant_request_id: `mr_${checkoutRequestId}`,
					checkout_request_id: checkoutRequestId,
					provider_receipt_number: input.receipt,
				},
			});
			await kit.pool.query(
				`update invoices
				   set status = 'PAID', subtotal = $1, total = $1, amount_due = 0,
				       amount_paid = $1, payment_intent_id = $3, number = $4,
				       finalized_at = now(), paid_at = now(), updated_at = now()
				 where id = $2`,
				[
					input.amount,
					stripPrefix(invoice.id),
					intentId,
					`STK-${String(seq).padStart(6, "0")}`,
				],
			);
			return { customerId: customer.id, intentId, intent };
		};

		const pullStkReceipt = (input: {
			receipt: string;
			billRef: string;
			amount: number;
			paidAtMs: number;
		}) =>
			// SAFETY: recoverPulledC2BTransaction reads only ctx.context from the endpoint context.
			recoverPulledC2BTransaction({ context } as never, {
				transaction_id: input.receipt,
				trx_date: "",
				transaction_at: input.paidAtMs,
				msisdn: "254700000001",
				transaction_type: "Pay Bill",
				bill_ref_number: input.billRef,
				amount: input.amount,
			});

		const receiptRow = async (receipt: string) => {
			const { rows } = await kit.pool.query<{
				id: string;
				payment_intent_id: string | null;
			}>(
				"select id, payment_intent_id from payment_receipts where provider_transaction_id = $1",
				[receipt],
			);
			return rows[0]!;
		};

		test("an STK payment prompted right after its intent was created claims its pulled receipt", async () => {
			const paidAtMs = Date.now() - 5 * MINUTE_MS;
			const stk = await seedPaidStkPayment({
				receipt: "QKSTKFRESH",
				amount: 10_000,
				paidAtMs,
				intentCreatedAtMs: paidAtMs - 2 * MINUTE_MS,
			});

			expect(
				await pullStkReceipt({
					receipt: "QKSTKFRESH",
					billRef: stkAccountReference(stk.intent),
					amount: 10_000,
					paidAtMs,
				}),
			).toBe("recovered");
			expect((await receiptRow("QKSTKFRESH")).payment_intent_id).toBe(
				stk.intentId,
			);
		});

		test("an STK payment re-prompted an hour after its intent was created claims its pulled receipt", async () => {
			const paidAtMs = Date.now() - 5 * MINUTE_MS;
			const stk = await seedPaidStkPayment({
				receipt: "QKSTKLATE1",
				amount: 10_000,
				paidAtMs,
				intentCreatedAtMs: paidAtMs - 60 * MINUTE_MS,
			});

			const outcome = await pullStkReceipt({
				receipt: "QKSTKLATE1",
				billRef: stkAccountReference(stk.intent),
				amount: 10_000,
				paidAtMs,
			});

			expect({
				outcome,
				payment_intent_id: (await receiptRow("QKSTKLATE1")).payment_intent_id,
			}).toEqual({ outcome: "recovered", payment_intent_id: stk.intentId });
		});

		test("the pulled receipt of an STK payment re-prompted an hour after its intent was created cannot be credited to the balance a second time", async () => {
			const paidAtMs = Date.now() - 5 * MINUTE_MS;
			const stk = await seedPaidStkPayment({
				receipt: "QKSTKLATE2",
				amount: 10_000,
				paidAtMs,
				intentCreatedAtMs: paidAtMs - 60 * MINUTE_MS,
			});
			await pullStkReceipt({
				receipt: "QKSTKLATE2",
				billRef: stkAccountReference(stk.intent),
				amount: 10_000,
				paidAtMs,
			});
			const receipt = await receiptRow("QKSTKLATE2");

			const credit = creditPaymentReceipt(
				kit.internalAdapter,
				kit.adapter,
				{ receiptId: receipt.id, customerId: stk.customerId },
				{ apiVersion: DEFAULT_VERSION, requestId: "req_credit" },
			);

			await expect(credit).rejects.toMatchObject({
				errorCode: "PAYMENT_RECEIPT_ALREADY_APPLIED",
			});
			const { rows } = await kit.pool.query<{ balance: number }>(
				"select coalesce((select balance from customer_balances where customer_id = $1 and currency = 'KES'), 0)::int as balance",
				[stripPrefix(stk.customerId)],
			);
			expect(rows[0]!.balance).toBe(0);
		});
	},
);
