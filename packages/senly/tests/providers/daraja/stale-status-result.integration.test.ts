import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import type { LogContext } from "@senly/logger";
import {
	Currency,
	PaymentIntentStatus,
	ProviderCallbackOutcome,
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

import { stripPrefix } from "@/core/db/utils";
import {
	darajaCallbackOutcome,
	processDarajaCallback,
} from "@/core/providers/daraja/process";
import { issueTransactionStatusQuery } from "@/core/providers/daraja/status-query";
import type { PaymentContext } from "@/core/types/context";
import { NO_CANCEL } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"Daraja status Result for a completed or reversed payment (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		const store = new Map<string, unknown>();
		const redis = {
			get: async <T>(key: string): Promise<T | null> => {
				// SAFETY: in-memory test redis returns the value previously stored under key.
				return (store.get(key) ?? null) as T | null;
			},
			set: async <T>(key: string, value: T) => {
				store.set(key, value);
			},
		};
		const warnings: Array<{ message: string; fields: LogContext | undefined }> =
			[];

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext>({
				options: { version: "2026-11-26", redis },
				version: "2026-11-26",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				logger: {
					info: () => {},
					warn: (message: string, fields?: LogContext) => {
						warnings.push({ message, fields });
					},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			store.clear();
			warnings.length = 0;
		});

		const seedPayment = async (status: TransactionStatus) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `stale-${randomUUID()}@example.com`,
				first_name: "Njeri",
				phone_number: "+254700000003",
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1000,
				currency: Currency.KES,
				phone_number: "+254700000003",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const receipt = `RCPT${randomUUID().slice(0, 6).toUpperCase()}`;
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: receipt,
					completed_at: new Date(),
				},
			);
			const payment = await kit.internalAdapter.createTransaction({
				currency: "KES",
				customer_id: customer.id,
				payment_intent_id: intent.id,
				amount: 1000,
				type: Transaction.PAYMENT,
				status: TransactionStatus.COMPLETED,
				provider: "DARAJA",
				provider_reference: receipt,
			});
			await kit.pool.query(
				"update transactions set status = $1 where id = $2",
				[status, stripPrefix(payment.id)],
			);
			return { payment, receipt };
		};

		const deliverStatusResult = async (receipt: string, status: string) => {
			const originator = `oc_${randomUUID()}`;
			await issueTransactionStatusQuery(
				{
					transactionStatusQuery: async () => ({
						OriginatorConversationID: originator,
						ConversationID: `AG_${randomUUID()}`,
						ResponseCode: "0",
						ResponseDescription: "Accept the service request successfully.",
					}),
				},
				redis,
				{ original_conversation_id: `oc_superseded_${randomUUID()}` },
				NO_CANCEL,
			);
			return processDarajaCallback(context, {
				Result: {
					ResultType: 0,
					ResultCode: 0,
					ResultDesc: "The service request is processed successfully.",
					OriginatorConversationID: originator,
					ConversationID: `AG_${randomUUID()}`,
					TransactionID: "OEI2AK4XXX",
					ResultParameters: {
						ResultParameter: [
							{ Key: "TransactionStatus", Value: status },
							{ Key: "ReceiptNo", Value: receipt },
						],
					},
				},
			});
		};

		const transactionStatus = async (id: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from transactions where id = $1",
				[stripPrefix(id)],
			);
			return rows[0]?.status;
		};

		const recordedResultStatuses = async () => {
			const { rows } = await kit.pool.query<{ status: string }>(
				`select status from provider_event_records
				 where event_type = 'transaction.status.result'`,
			);
			return rows.map((row) => row.status);
		};

		const ignoredWarning = (
			transactionId: string,
			currentStatus: TransactionStatus,
			reportedStatus: TransactionStatus,
		) => ({
			message:
				"Ignoring Daraja transaction status Result: the transaction cannot move to the reported status",
			fields: expect.objectContaining({
				code: "DARAJA_TRANSACTION_STATUS_RESULT_IGNORED",
				transactionId,
				currentStatus,
				reportedStatus,
			}),
		});

		test("a Completed Result for a query whose refund moved on leaves a REVERSED payment REVERSED", async () => {
			const { payment, receipt } = await seedPayment(
				TransactionStatus.REVERSED,
			);

			const outcome = await deliverStatusResult(receipt, "Completed");

			expect(outcome).toMatchObject({
				kind: "transaction_status",
				matched: true,
				rejection: "transaction_status_not_allowed",
			});
			expect(darajaCallbackOutcome(outcome)).toMatchObject({
				outcome: ProviderCallbackOutcome.REFUSED,
				outcome_code: "transaction_status_not_allowed",
			});
			expect(await transactionStatus(payment.id)).toBe(
				TransactionStatus.REVERSED,
			);
			expect(await recordedResultStatuses()).toEqual(["ignored"]);
			expect(warnings).toEqual([
				ignoredWarning(
					payment.id,
					TransactionStatus.REVERSED,
					TransactionStatus.COMPLETED,
				),
			]);
		});

		test("a Declined Result leaves a REVERSED payment REVERSED", async () => {
			const { payment, receipt } = await seedPayment(
				TransactionStatus.REVERSED,
			);

			const outcome = await deliverStatusResult(receipt, "Declined");

			expect(outcome).toMatchObject({
				rejection: "transaction_status_not_allowed",
			});
			expect(await transactionStatus(payment.id)).toBe(
				TransactionStatus.REVERSED,
			);
			expect(await recordedResultStatuses()).toEqual(["ignored"]);
			expect(warnings).toEqual([
				ignoredWarning(
					payment.id,
					TransactionStatus.REVERSED,
					TransactionStatus.FAILED,
				),
			]);
		});

		test("a repeated Reversed Result on a REVERSED payment is processed", async () => {
			const { payment, receipt } = await seedPayment(
				TransactionStatus.REVERSED,
			);

			const outcome = await deliverStatusResult(receipt, "Reversed");

			expect(outcome).not.toHaveProperty("rejection");
			expect(darajaCallbackOutcome(outcome)).toMatchObject({
				outcome: ProviderCallbackOutcome.PROCESSED,
			});
			expect(await transactionStatus(payment.id)).toBe(
				TransactionStatus.REVERSED,
			);
			expect(await recordedResultStatuses()).toEqual(["processed"]);
			expect(warnings).toEqual([]);
		});

		test("a Completed Result still corrects a FAILED payment", async () => {
			const { payment, receipt } = await seedPayment(TransactionStatus.FAILED);

			const outcome = await deliverStatusResult(receipt, "Completed");

			expect(outcome).not.toHaveProperty("rejection");

			expect(await transactionStatus(payment.id)).toBe(
				TransactionStatus.COMPLETED,
			);
			expect(await recordedResultStatuses()).toEqual(["processed"]);
			expect(warnings).toEqual([]);
		});

		test.each(["Declined", "Cancelled", "Expired"])(
			"a COMPLETED payment stays COMPLETED on a %s Result",
			async (reported) => {
				const { payment, receipt } = await seedPayment(
					TransactionStatus.COMPLETED,
				);

				const outcome = await deliverStatusResult(receipt, reported);

				expect(outcome).toMatchObject({
					kind: "transaction_status",
					matched: true,
					rejection: "transaction_status_not_allowed",
				});
				expect(darajaCallbackOutcome(outcome)).toMatchObject({
					outcome: ProviderCallbackOutcome.REFUSED,
					outcome_code: "transaction_status_not_allowed",
				});
				expect(await transactionStatus(payment.id)).toBe(
					TransactionStatus.COMPLETED,
				);
				expect(await recordedResultStatuses()).toEqual(["ignored"]);
				expect(warnings).toEqual([
					ignoredWarning(
						payment.id,
						TransactionStatus.COMPLETED,
						TransactionStatus.FAILED,
					),
				]);
			},
		);

		test("a repeated Completed Result on a COMPLETED payment is processed", async () => {
			const { payment, receipt } = await seedPayment(
				TransactionStatus.COMPLETED,
			);

			const outcome = await deliverStatusResult(receipt, "Completed");

			expect(outcome).not.toHaveProperty("rejection");
			expect(darajaCallbackOutcome(outcome)).toMatchObject({
				outcome: ProviderCallbackOutcome.PROCESSED,
			});
			expect(await transactionStatus(payment.id)).toBe(
				TransactionStatus.COMPLETED,
			);
			expect(await recordedResultStatuses()).toEqual(["processed"]);
			expect(warnings).toEqual([]);
		});
	},
);
