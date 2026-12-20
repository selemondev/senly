import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import {
	Currency,
	EventsEnum,
	PaymentIntentStatus,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { lateCheckoutCreditKey } from "@/core/checkout/late-payment-credit";
import { creditBalance } from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import { recordExternalReversal } from "@/core/payments/external-reversal";
import type { InternalAdapter } from "@/core/types/context";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const writer = { apiVersion: "2026-11-26", requestId: "external-reversal" };

describe.skipIf(skip !== null)(
	"recordExternalReversal (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const seedPaidIntent = async (amount: number) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `reversal-${randomUUID()}@example.com`,
				first_name: "Achieng",
				phone_number: "+254700000002",
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: "+254700000002",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const receipt = `MPESA_${randomUUID().slice(0, 8)}`;
			const succeeded =
				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.REQUIRES_CONFIRMATION],
					{
						status: PaymentIntentStatus.SUCCEEDED,
						provider_transaction_id: receipt,
						completed_at: new Date(),
					},
				);
			expect(succeeded).toBeTruthy();
			const payment = await kit.internalAdapter.createTransaction({
				currency: "KES",
				customer_id: customer.id,
				payment_intent_id: intent.id,
				amount,
				type: Transaction.PAYMENT,
				status: TransactionStatus.COMPLETED,
				provider: "DARAJA",
				provider_reference: receipt,
			});
			return { intent, payment };
		};

		const transactionStatus = async (id: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from transactions where id = $1",
				[stripPrefix(id)],
			);
			return rows[0]?.status;
		};

		test("marks the completed payment REVERSED when the reversal covers the whole intent", async () => {
			const { intent, payment } = await seedPaidIntent(1000);

			const reversal = await recordExternalReversal(
				kit.internalAdapter,
				kit.adapter,
				{ paymentIntentId: intent.id, providerReference: "RVS_FULL" },
				writer,
			);

			expect(reversal.reversedTransaction?.status).toBe(
				TransactionStatus.REVERSED,
			);
			expect(await transactionStatus(payment.id)).toBe(
				TransactionStatus.REVERSED,
			);
			expect(reversal.events.map((event) => event.type)).toContain(
				EventsEnum.TRANSACTION_REVERSED,
			);
		});

		test("leaves the payment alone when another writer moved it off COMPLETED after the read", async () => {
			const { intent, payment } = await seedPaidIntent(1000);
			const racing: InternalAdapter = {
				...kit.internalAdapter,
				findTransactionsByPaymentIntent: async (paymentIntentId) => {
					const rows =
						await kit.internalAdapter.findTransactionsByPaymentIntent(
							paymentIntentId,
						);
					await kit.pool.query(
						"update transactions set status = 'FAILED' where id = $1",
						[stripPrefix(payment.id)],
					);
					return rows;
				},
			};

			const reversal = await recordExternalReversal(
				racing,
				kit.adapter,
				{ paymentIntentId: intent.id, providerReference: "RVS_RACE" },
				writer,
			);

			expect(reversal.reversedTransaction).toBeNull();
			expect(await transactionStatus(payment.id)).toBe(
				TransactionStatus.FAILED,
			);
			expect(reversal.events.map((event) => event.type)).not.toContain(
				EventsEnum.TRANSACTION_REVERSED,
			);
		});

		test("reverses only what a late-payment credit left refundable", async () => {
			const { intent } = await seedPaidIntent(1000);
			await creditBalance(
				kit.internalAdapter,
				kit.adapter,
				{
					customerId: intent.customer_id,
					type: "ADJUSTMENT",
					amount: 600,
					currency: Currency.KES,
					paymentIntentId: intent.id,
					idempotencyKey: lateCheckoutCreditKey("expired_checkout", intent.id),
				},
				writer,
			);

			const whole = await recordExternalReversal(
				kit.internalAdapter,
				kit.adapter,
				{
					paymentIntentId: intent.id,
					providerReference: "RVS_WHOLE",
					amount: 1000,
				},
				writer,
			).then(
				() => null,
				(error: { errorCode?: string }) => error.errorCode,
			);
			const rest = await recordExternalReversal(
				kit.internalAdapter,
				kit.adapter,
				{ paymentIntentId: intent.id, providerReference: "RVS_REST" },
				writer,
			);

			expect({ whole, rest: rest.refund.amount }).toEqual({
				whole: "REFUND_AMOUNT_EXCEEDS_PAYMENT",
				rest: 400,
			});
		});
	},
);
