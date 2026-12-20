import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { Currency, PaymentIntentStatus } from "@senly/shared";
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
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { creditPaymentReceipt } from "@/core/payments/credit-payment-receipt";
import { stkAccountReference } from "@/core/payments/stk-receipt";
import { stkReconciliation } from "@/core/payments/stk-reconciliation";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import { createRuntimeEvents } from "@/core/runtime/events";
import type {
	GenericEndpointContext,
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type { PaymentCallbackJobData } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const RECEIPT = "QKLATE0001";
const AMOUNT_KES = 500;
const PHONE = "254712345678";

describe.skipIf(skip !== null)(
	"a late STK success whose receipt number is already recorded (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			stubDarajaCollectEnv();
			context = partialFake<PaymentRequestContext>({
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				secret: "stk-late-success-secret-0123456789abcdef",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: createRuntimeEvents(),
				plugins: [],
				pluginEvents: {},
				requestId: "req_stk_late_success",
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
					logWarning: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		}, 60_000);

		const seedLateStk = async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `late-success-${randomUUID()}@example.com`,
				first_name: "Akinyi",
				phone_number: `+${PHONE}`,
			});
			await recoverPulledC2BTransaction(
				partialFake<GenericEndpointContext>({ context }),
				{
					transaction_id: RECEIPT,
					trx_date: "",
					transaction_at: Date.now(),
					msisdn: PHONE,
					transaction_type: "Pay Bill",
					bill_ref_number: "NOMATCH",
					amount: AMOUNT_KES * 100,
				},
			);
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from payment_receipts where provider_transaction_id = $1",
				[RECEIPT],
			);
			const credit = await creditPaymentReceipt(
				kit.internalAdapter,
				kit.adapter,
				{ receiptId: rows[0]!.id, customerId: customer.id },
				{ apiVersion: DEFAULT_VERSION, requestId: "req_credit" },
			);
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: AMOUNT_KES * 100,
				currency: Currency.KES,
				phone_number: `+${PHONE}`,
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const intentId = stripPrefix(intent.id);
			await kit.pool.query(
				"update payment_intents set status = 'PROCESSING' where id = $1",
				[intentId],
			);
			await kit.internalAdapter.updatePaymentIntent(intentId, {
				provider_transaction_id: `ws_CO_${intentId}`,
			});
			await kit.pool.query(
				"update payment_receipts set payment_reference = $2 where provider_transaction_id = $1",
				[RECEIPT, stkAccountReference({ id: intentId })],
			);
			return {
				customerId: stripPrefix(customer.id),
				intentId,
				holderId: credit.paymentIntent.id,
			};
		};

		const lateSuccess = (
			intentId: string,
			eventId = `EVT_${intentId}`,
			receipt?: string,
		): PaymentCallbackJobData => ({
			provider: "DARAJA",
			provider_account_id: "600000",
			payment_intent_id: intentId,
			provider_transaction_id: `ws_CO_${intentId}`,
			provider_event_id: eventId,
			provider_event_payload_hash: `hash_${eventId}`,
			provider_receipt_number: receipt,
			result_code: 0,
			result_description: "The service request is processed successfully.",
			amount: AMOUNT_KES * 100,
		});

		const callback = (data: PaymentCallbackJobData) =>
			handlePaymentCallbackDurable(
				data,
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);

		const adjustmentsFor = async (intentId: string) =>
			(
				await kit.pool.query<{ id: string; amount: number; type: string }>(
					"select id, amount, type from customer_balance_transactions where payment_intent_id = $1 and type = 'ADJUSTMENT'",
					[intentId],
				)
			).rows;

		const balanceOf = async (customerId: string) =>
			Number(
				(
					await kit.pool.query<{ balance: string }>(
						"select balance from customer_balances where customer_id = $1 and currency = 'KES'",
						[customerId],
					)
				).rows[0]?.balance ?? 0,
			);

		type ReconciliationEventData = {
			payment_intent_id?: string;
			receipt_number?: string;
			holder_payment_intent_id?: string;
		};

		const eventsOf = async (type: string, intentId: string) =>
			(
				await kit.pool.query<{ data: ReconciliationEventData }>(
					"select data from events where type = $1 and object_id = $2",
					[type, intentId],
				)
			).rows;

		const clearingLegsFor = async (intentId: string) =>
			(
				await kit.pool.query<{
					account: string;
					direction: string;
					amount: string;
				}>(
					"select account, direction, amount from ledger_entries where source_type = 'customer_balance_transaction' and source_id in (select id::text from customer_balance_transactions where payment_intent_id = $1) order by account",
					[intentId],
				)
			).rows;

		test("credits the amount to the customer's balance and sends the reconciliation event", async () => {
			const { customerId, intentId, holderId } = await seedLateStk();
			const balanceBefore = await balanceOf(customerId);

			await callback(lateSuccess(intentId));

			const intent = await kit.internalAdapter.findPaymentIntentById(intentId);
			const attempt = (
				await kit.internalAdapter.findLatestPaymentAttempts([intentId])
			).get(addPrefix("payment_intents", intentId));
			expect(intent?.status).toBe(PaymentIntentStatus.PROCESSING);
			const adjustments = await adjustmentsFor(intentId);
			expect(adjustments).toHaveLength(1);
			expect(adjustments[0]?.amount).toBe(AMOUNT_KES * 100);
			expect(await balanceOf(customerId)).toBe(
				balanceBefore + AMOUNT_KES * 100,
			);
			const reconciliation = stkReconciliation(attempt!);
			expect(reconciliation).toMatchObject({
				receipt_number: RECEIPT,
				holder_payment_intent_id: holderId,
				balance_transaction_id: `cbt_${adjustments[0]?.id}`,
			});
			expect(reconciliation?.credited_at).toBeTypeOf("number");
			const events = await eventsOf(
				"payment_intent.requires_reconciliation",
				intentId,
			);
			expect(events).toHaveLength(1);
			expect(events[0]?.data).toEqual({
				payment_intent_id: intent?.id,
				receipt_number: RECEIPT,
				holder_payment_intent_id: holderId,
			});
			expect(await clearingLegsFor(intentId)).toEqual([
				{
					account: "PROVIDER_CLEARING",
					direction: "DEBIT",
					amount: AMOUNT_KES * 100,
				},
				{
					account: "CUSTOMER_BALANCE",
					direction: "CREDIT",
					amount: AMOUNT_KES * 100,
				},
			]);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("flags without crediting when the callback carries the receipt number already recorded", async () => {
			const { customerId, intentId, holderId } = await seedLateStk();
			const balanceBefore = await balanceOf(customerId);

			await callback(lateSuccess(intentId, `EVT_${intentId}`, RECEIPT));

			const attempt = (
				await kit.internalAdapter.findLatestPaymentAttempts([intentId])
			).get(addPrefix("payment_intents", intentId));
			expect(await adjustmentsFor(intentId)).toEqual([]);
			expect(await balanceOf(customerId)).toBe(balanceBefore);
			expect(await clearingLegsFor(intentId)).toEqual([]);
			expect(stkReconciliation(attempt!)).toMatchObject({
				receipt_number: RECEIPT,
				holder_payment_intent_id: holderId,
			});
			expect(stkReconciliation(attempt!)?.credited_at).toBeUndefined();
			expect(
				await eventsOf("payment_intent.requires_reconciliation", intentId),
			).toHaveLength(1);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("a replayed callback credits and announces nothing twice", async () => {
			const { customerId, intentId } = await seedLateStk();
			await callback(lateSuccess(intentId));
			const balanceAfterFirst = await balanceOf(customerId);

			await callback(lateSuccess(intentId, `EVT_replay_${intentId}`));
			await callback(lateSuccess(intentId));

			expect(await adjustmentsFor(intentId)).toHaveLength(1);
			expect(await balanceOf(customerId)).toBe(balanceAfterFirst);
			expect(
				await eventsOf("payment_intent.requires_reconciliation", intentId),
			).toHaveLength(1);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("flags and announces without crediting when the customer is deleted", async () => {
			const { customerId, intentId, holderId } = await seedLateStk();
			await kit.pool.query(
				"update customers set deleted = true where id = $1",
				[customerId],
			);

			await callback(lateSuccess(intentId));

			const attempt = (
				await kit.internalAdapter.findLatestPaymentAttempts([intentId])
			).get(addPrefix("payment_intents", intentId));
			expect(stkReconciliation(attempt!)).toMatchObject({
				receipt_number: RECEIPT,
				holder_payment_intent_id: holderId,
			});
			expect(stkReconciliation(attempt!)?.credited_at).toBeUndefined();
			expect(await adjustmentsFor(intentId)).toEqual([]);
			expect(
				await eventsOf("payment_intent.requires_reconciliation", intentId),
			).toHaveLength(1);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});
	},
);
