import { randomUUID } from "node:crypto";

import { ProviderRequestStatus } from "@senly/machines";
import { PaymentIntentStatus, PayoutStatus, RefundStatus } from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { openStkRound } from "@/core/payments/attempts/attempt-rounds";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { protectC2BConfirmation } from "@/core/providers/daraja/status-query";
import {
	convertLegacyQueueJobs,
	findLegacyQueueJobs,
	LEGACY_CONVERSION_MARKER_KEY,
	legacyConversionMarkerKey,
	wrapBullRedisClient,
} from "@/core/queue/convert-legacy-jobs";
import {
	attemptCheckJobId,
	attemptSendJobId,
	enqueueC2BConfirmationVerification,
	enqueueC2BTransactionStatusVerification,
	enqueueHeldC2BConfirmation,
	enqueuePaymentCallback,
	enqueuePaymentInitiation,
	enqueuePaymentStatusCheck,
	enqueuePayoutInitiation,
	enqueuePayoutResult,
	enqueuePayoutStatusCheck,
	enqueueRefundInitiation,
	enqueueRefundResult,
	enqueueRefundReversalStatusCheck,
	enqueueStkPromptChargeCheck,
	enqueueStkReceiptVerification,
	payoutCheckJobId,
	payoutSendJobId,
	receiptVerifyJobId,
	refundCheckJobId,
	refundSendJobId,
} from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createTestDarajaAdapter } from "@/test-support/daraja";
import { KES_MPESA } from "@/test-support/ledger-network";
import type { TestDatabase } from "@/test-support/pg-harness";

const createTestLogger = (): PaymentContext["logger"] => ({
	info: () => {},
	warn: () => {},
	error: () => {},
	set: () => {},
	logWarning: () => {},
	flush: async () => {},
});
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();
const INSTANCE_SECRET =
	"a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2";

describe.skipIf(skip !== null)(
	"first-start legacy queue conversion (real Redis + BullMQ + Postgres)",
	() => {
		let database: TestDatabase;
		let redis: TestRedis;
		let rawRedis: Redis;
		let queues: InternalQueues;
		let context: PaymentContext;
		let darajaAdapter: ReturnType<typeof createTestDarajaAdapter>;
		let breakers: ReturnType<typeof createProviderCircuitBreakers>;
		let customerId: string;

		beforeAll(async () => {
			database = await createTestDatabase();
			redis = await createTestRedis();
			rawRedis = new Redis({ host: redis.host, port: redis.port });
			const prefix = `test-conv-${Math.trunc(process.hrtime()[1]).toString(36)}`;
			queues = createQueues({ connection: redis.connection, prefix });

			darajaAdapter = createTestDarajaAdapter({});
			const registry = new ProviderRegistry();
			registry.register(darajaAdapter);
			breakers = createProviderCircuitBreakers(registry);

			const partialOptions: Partial<PaymentContext["options"]> = {};
			// SAFETY: legacy conversion tests do not read database/redis from context.options.
			const testOptions = partialOptions as PaymentContext["options"];
			const partialContext: Partial<PaymentContext> = {
				adapter: database.adapter,
				internalAdapter: database.internalAdapter,
				paymentRegistry: registry,
				internalQueues: queues,
				secret: INSTANCE_SECRET,
				version: DEFAULT_VERSION,
				logger: createTestLogger(),
				options: testOptions,
			};
			// SAFETY: test context provides every field read by legacy queue conversion.
			context = partialContext as PaymentContext;

			const customer = await database.internalAdapter.createCustomer({
				first_name: "Amina",
				last_name: "Ochieng",
				email: `conv-${randomUUID()}@example.com`,
				phone_number: "254712345678",
			});
			customerId = customer.id;
		}, 120_000);

		afterAll(async () => {
			breakers?.webhook.shutdown();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue?.close()),
			);
			rawRedis?.disconnect();
			await redis?.teardown();
			await database?.teardown();
		}, 60_000);

		test("a Redis fixture with one job of every old type, converted twice, reaches the same end state for every payment", async () => {
			const { internalAdapter, adapter } = database;
			const stores = {
				adapter,
				internalAdapter,
				paymentRegistry: context.paymentRegistry,
			};

			const initIntent = await internalAdapter.createPaymentIntent({
				customer_id: customerId,
				amount: 10_000,
				currency: "KES",
				phone_number: "254712345678",
				provider: "DARAJA",
			});
			await internalAdapter.updatePaymentIntentStatusIfCurrent(
				initIntent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.PROCESSING },
			);
			const unsentAttempt = await openStkRound(stores, initIntent, {
				dunningAttempt: null,
			});

			const callbackIntent = await internalAdapter.createPaymentIntent({
				customer_id: customerId,
				amount: 20_000,
				currency: "KES",
				phone_number: "254712345678",
				provider: "DARAJA",
			});
			await internalAdapter.updatePaymentIntentStatusIfCurrent(
				callbackIntent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.PROCESSING },
			);
			const cbAttempt = await openStkRound(stores, callbackIntent, {
				dunningAttempt: null,
			});
			await internalAdapter.updatePaymentAttemptStatusIfCurrent(
				cbAttempt.id,
				["STARTED"],
				{
					status: "PENDING",
					provider_reference: "ws_CO_LEGACY_CB_1",
					sent_at: new Date(),
				},
			);

			const chargeCheckIntent = await internalAdapter.createPaymentIntent({
				customer_id: customerId,
				amount: 15_000,
				currency: "KES",
				phone_number: "254712345678",
				provider: "DARAJA",
			});
			await internalAdapter.updatePaymentIntentStatusIfCurrent(
				chargeCheckIntent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.PROCESSING },
			);
			const chargeAttempt = await openStkRound(stores, chargeCheckIntent, {
				dunningAttempt: null,
			});
			await internalAdapter.updatePaymentAttemptStatusIfCurrent(
				chargeAttempt.id,
				["STARTED"],
				{
					status: "PENDING",
					provider_reference: "ws_CO_CHARGE_CHK_1",
					sent_at: new Date(),
				},
			);

			const settledForRefund = await internalAdapter.createPaymentIntent({
				customer_id: customerId,
				amount: 50_000,
				currency: "KES",
				phone_number: "254712345678",
				provider: "DARAJA",
			});
			await internalAdapter.updatePaymentIntentStatusIfCurrent(
				settledForRefund.id,
				[
					PaymentIntentStatus.REQUIRES_CONFIRMATION,
					PaymentIntentStatus.PROCESSING,
				],
				{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
			);
			await postLedgerGroup(
				adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					sourceId: settledForRefund.id,
					amount: 50_000,
				}),
			);
			const unsentRefund = await internalAdapter.createRefund({
				payment_intent_id: settledForRefund.id,
				customer_id: customerId,
				amount: 10_000,
				currency: "KES",
				provider: "DARAJA",
			});
			await internalAdapter.updateRefundStatusIfCurrent(
				unsentRefund.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING },
			);

			const settledForRefundResult = await internalAdapter.createPaymentIntent({
				customer_id: customerId,
				amount: 40_000,
				currency: "KES",
				phone_number: "254712345678",
				provider: "DARAJA",
			});
			await internalAdapter.updatePaymentIntentStatusIfCurrent(
				settledForRefundResult.id,
				[
					PaymentIntentStatus.REQUIRES_CONFIRMATION,
					PaymentIntentStatus.PROCESSING,
				],
				{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
			);
			await postLedgerGroup(
				adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					sourceId: settledForRefundResult.id,
					amount: 40_000,
				}),
			);
			const resultRefund = await internalAdapter.createRefund({
				payment_intent_id: settledForRefundResult.id,
				customer_id: customerId,
				amount: 10_000,
				currency: "KES",
				provider: "DARAJA",
			});
			await internalAdapter.updateRefundStatusIfCurrent(
				resultRefund.id,
				[RefundStatus.PENDING],
				{
					status: RefundStatus.PROCESSING,
					provider_reference: "orig_rev_result_1",
					provider_metadata: {
						originator_conversation_id: "orig_rev_result_1",
					},
				},
			);

			const unsentPayout = await internalAdapter.createPayout({
				customer_id: customerId,
				amount: 12_000,
				currency: "KES",
				recipient_identifier: "254712345678",
				originator_conversation_id: `orig_po_init_${randomUUID()}`,
			});
			await internalAdapter.updatePayoutStatusIfCurrent(
				unsentPayout.id,
				[PayoutStatus.PENDING],
				{ status: PayoutStatus.PROCESSING },
			);

			const resultPayout = await internalAdapter.createPayout({
				customer_id: customerId,
				amount: 18_000,
				currency: "KES",
				recipient_identifier: "254712345678",
				originator_conversation_id: `orig_po_res_${randomUUID()}`,
			});
			await internalAdapter.updatePayoutStatusIfCurrent(
				resultPayout.id,
				[PayoutStatus.PENDING],
				{ status: PayoutStatus.PROCESSING },
			);

			const protectedC2BStatus = protectC2BConfirmation(
				{
					TransactionType: "Pay Bill",
					TransID: "C2B_STATUS_TX_1",
					TransTime: "20261126120000",
					TransAmount: "150.00",
					BusinessShortCode: "174379",
					BillRefNumber: "INV-C2B-2",
					MSISDN: "254799000111",
					FirstName: "Grace",
				},
				INSTANCE_SECRET,
			);
			const protectedC2BHeld = protectC2BConfirmation(
				{
					TransactionType: "Pay Bill",
					TransID: "C2B_HELD_TX_1",
					TransTime: "20261126120500",
					TransAmount: "250.00",
					BusinessShortCode: "174379",
					BillRefNumber: "INV-C2B-3",
					MSISDN: "254799000222",
					FirstName: "David",
				},
				INSTANCE_SECRET,
			);

			const seedAllLegacyJobs = async () => {
				await queues.payment.upsertJobScheduler(
					"payment-status-poll",
					{ every: 30_000 },
					{ name: "poll-stuck-payments", data: { type: "status_poll" } },
				);
				await queues.payment.upsertJobScheduler(
					"pull-recovery-sweep",
					{ every: 600_000 },
					{
						name: "sweep-pulled-transactions",
						data: { type: "pull_recovery_sweep" },
					},
				);

				await enqueuePaymentInitiation(queues, {
					payment_intent_id: initIntent.id,
					provider: "DARAJA",
					provider_account_id: "default",
					amount: 10_000,
					currency: "KES",
					initiation_attempt: "round-1",
				});
				await enqueuePaymentStatusCheck(queues, {
					payment_intent_id: initIntent.id,
					provider: "DARAJA",
					provider_account_id: "default",
					provider_transaction_id: "ws_CO_SC_1",
					attempt: 1,
					max_attempts: 3,
				});
				await queues.payment.add(
					"legacy:status_poll",
					{ type: "status_poll" },
					{ jobId: "legacy-status-poll-1" },
				);
				await queues.payment.add(
					"legacy:pull_recovery",
					{ type: "pull_recovery_sweep" },
					{ jobId: "legacy-pull-recovery-1" },
				);
				await enqueueRefundInitiation(queues, {
					refund_id: unsentRefund.id,
					provider: "DARAJA",
					provider_account_id: "default",
				});
				await enqueueRefundReversalStatusCheck(queues, {
					refund_id: unsentRefund.id,
				});
				await enqueuePayoutInitiation(queues, {
					payout_id: unsentPayout.id,
					provider: "DARAJA",
					provider_account_id: "default",
				});
				await enqueuePayoutStatusCheck(queues, {
					payout_id: unsentPayout.id,
				});
				await enqueueC2BConfirmationVerification(
					queues,
					{
						transaction_id: "C2B_PULL_TX_1",
						transaction_time: "20261126115500",
						amount: 10_000,
						business_short_code: "174379",
						bill_ref_number: "INV-C2B-1",
						attempt: 1,
					},
					{ delay: 30_000 },
				);
				await enqueueC2BTransactionStatusVerification(
					queues,
					{
						transaction_id: "C2B_STATUS_TX_1",
						attempt: 1,
						confirmation: protectedC2BStatus,
					},
					{ delay: 45_000 },
				);
				await enqueueHeldC2BConfirmation(queues, {
					transaction_id: "C2B_HELD_TX_1",
					confirmation: protectedC2BHeld,
				});
				await enqueueStkReceiptVerification(
					queues,
					{
						callback: {
							provider: "DARAJA",
							provider_account_id: "default",
							payment_intent_id: callbackIntent.id,
							provider_transaction_id: "ws_CO_LEGACY_CB_1",
							provider_event_id: "evt_legacy_stk_rv_1",
							provider_event_payload_hash: "hash_stk_rv_1",
							provider_receipt_number: "STK_VERIFY_RCPT_1",
							amount: 20_000,
							result_code: 0,
							result_description: "Processed",
						},
						attempt: 2,
					},
					{ delay: 60_000 },
				);
				await enqueueStkPromptChargeCheck(
					queues,
					{
						payment_intent_id: chargeCheckIntent.id,
						checkout_request_id: "ws_CO_CHARGE_CHK_1",
						provider_account_id: "default",
						attempt: 1,
					},
					{ delay: 20_000 },
				);
			};

			await rawRedis.set("daraja:oauth:token", "tok_123", "PX", 120_000);
			await rawRedis.set(
				"daraja:issued_request:orig_1",
				'{"kind":"b2c"}',
				"PX",
				300_000,
			);
			await rawRedis.set(
				"daraja:c2b_validation_binding:old_hash",
				"skip_me",
				"PX",
				120_000,
			);
			await rawRedis.set(
				"daraja:c2b_confirmation_binding:old_hash",
				"skip_me",
				"PX",
				120_000,
			);

			const liveCallbackJob = await enqueuePaymentCallback(queues, {
				provider: "DARAJA",
				provider_account_id: "default",
				payment_intent_id: callbackIntent.id,
				provider_transaction_id: "ws_CO_LEGACY_CB_1",
				provider_event_id: "evt_legacy_cb_1",
				provider_event_payload_hash: "hash_cb_1",
				provider_receipt_number: "STK_CB_RCPT_1",
				amount: 20_000,
				result_code: 0,
				result_description: "The service request is processed successfully.",
				receipt_verified: true,
			});
			const liveRefundResultJob = await enqueueRefundResult(queues, {
				refund_id: resultRefund.id,
				provider: "DARAJA",
				provider_account_id: "default",
				provider_event_id: "evt_legacy_ref_1",
				provider_event_payload_hash: "hash_ref_1",
				result_code: 0,
				result_description: "The service request is processed successfully.",
				provider_transaction_id: "REV_TX_1",
				reversed_amount: 10_000,
			});
			const livePayoutResultJob = await enqueuePayoutResult(queues, {
				payout_id: resultPayout.id,
				provider: "DARAJA",
				provider_account_id: "default",
				provider_event_id: "evt_legacy_po_1",
				provider_event_payload_hash: "hash_po_1",
				source: "result",
				result_code: 0,
				result_description: "The service request is processed successfully.",
				provider_transaction_id: "B2C_TX_1",
				paid_amount: 18_000,
			});

			await seedAllLegacyJobs();
			const beforeConversion = await findLegacyQueueJobs(queues.payment);
			expect(beforeConversion.length).toBeGreaterThanOrEqual(13);
			expect(
				beforeConversion.some((entry) =>
					["callback", "refund_result", "payout_result"].includes(entry.type),
				),
			).toBe(false);

			const firstPass = await convertLegacyQueueJobs({
				queues,
				context,
				adapter,
				internalAdapter,
				apiVersion: DEFAULT_VERSION,
				queuePrefix: "senly",
			});
			expect(firstPass.skipped).toBe(false);
			expect(firstPass.remaining).toBe(0);
			expect(firstPass.copiedKeys).toBeGreaterThanOrEqual(2);
			expect(await findLegacyQueueJobs(queues.payment)).toEqual([]);
			expect(await queues.payment.getJob(liveCallbackJob.id!)).not.toBeNull();
			expect(
				await queues.payment.getJob(liveRefundResultJob.id!),
			).not.toBeNull();
			expect(
				await queues.payment.getJob(livePayoutResultJob.id!),
			).not.toBeNull();

			expect(await rawRedis.get("provider:daraja:oauth:token")).toBe("tok_123");
			expect(
				await rawRedis.pttl("provider:daraja:oauth:token"),
			).toBeGreaterThan(0);
			expect(await rawRedis.get("provider:daraja:issued_request:orig_1")).toBe(
				'{"kind":"b2c"}',
			);
			expect(
				await rawRedis.get("provider:daraja:c2b_validation_binding:old_hash"),
			).toBeNull();
			expect(
				await rawRedis.get("provider:daraja:c2b_confirmation_binding:old_hash"),
			).toBeNull();
			expect(await rawRedis.get(LEGACY_CONVERSION_MARKER_KEY)).toBe("1");
			expect(legacyConversionMarkerKey("tenant-a")).toBe(
				"tenant-a:queue:legacy_conversion:v1",
			);

			const skippedPass = await convertLegacyQueueJobs({
				queues,
				context,
				adapter,
				internalAdapter,
				apiVersion: DEFAULT_VERSION,
				queuePrefix: "senly",
			});
			expect(skippedPass.skipped).toBe(true);

			const c2bPullReceipt1 =
				await internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"mpesa",
					"C2B_PULL_TX_1",
				);
			const c2bStatusReceipt1 =
				await internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"mpesa",
					"C2B_STATUS_TX_1",
				);
			const c2bHeldReceipt1 =
				await internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"mpesa",
					"C2B_HELD_TX_1",
				);
			const stkVerifyReceipt1 =
				await internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"mpesa",
					"STK_VERIFY_RCPT_1",
				);

			expect(c2bPullReceipt1?.status).toBe("DETECTED");
			expect(c2bStatusReceipt1?.status).toBe("DETECTED");
			expect(c2bStatusReceipt1?.payer_phone_number).toBe("254799000111");
			expect(c2bHeldReceipt1?.status).toBe("DETECTED");
			expect(c2bHeldReceipt1?.payer_phone_number).toBe("254799000222");
			expect(stkVerifyReceipt1?.status).toBe("DETECTED");

			expect(
				await queues.payment.getJob(attemptSendJobId(unsentAttempt.id)),
			).not.toBeNull();
			expect(
				await queues.payment.getJob(attemptCheckJobId(chargeAttempt.id)),
			).not.toBeNull();
			expect(
				await queues.payment.getJob(refundSendJobId(unsentRefund.id)),
			).not.toBeNull();
			expect(
				await queues.payment.getJob(refundCheckJobId(unsentRefund.id)),
			).not.toBeNull();
			expect(
				await queues.payment.getJob(payoutSendJobId(unsentPayout.id)),
			).not.toBeNull();
			expect(
				await queues.payment.getJob(payoutCheckJobId(unsentPayout.id)),
			).not.toBeNull();
			expect(
				await queues.payment.getJob(receiptVerifyJobId(c2bPullReceipt1!.id)),
			).not.toBeNull();
			expect(
				await queues.payment.getJob(receiptVerifyJobId(c2bStatusReceipt1!.id)),
			).not.toBeNull();
			expect(
				await queues.payment.getJob(receiptVerifyJobId(c2bHeldReceipt1!.id)),
			).not.toBeNull();
			expect(
				await queues.payment.getJob(receiptVerifyJobId(stkVerifyReceipt1!.id)),
			).not.toBeNull();

			await queues.payment.pause();
			try {
				const pausedJobId = `pay-init-paused-${initIntent.id}`;
				await queues.payment.add(
					"payment:initiate:DARAJA",
					{
						type: "payment_initiation",
						data: {
							payment_intent_id: initIntent.id,
							provider: "DARAJA",
							provider_account_id: "default",
							amount: 10_000,
							currency: "KES",
							initiation_attempt: "paused-round-1",
						},
					},
					{ jobId: pausedJobId },
				);
				const waitKey = `bull:${queues.payment.name}:wait`;
				const pausedKey = `bull:${queues.payment.name}:paused`;
				await rawRedis.lrem(waitKey, 0, pausedJobId);
				await rawRedis.rpush(pausedKey, pausedJobId);
				const pausedLegacy = await findLegacyQueueJobs(queues.payment);
				expect(
					pausedLegacy.some(
						(entry) =>
							entry.type === "payment_initiation" && entry.state === "paused",
					),
				).toBe(true);
				const pausedConverted = await convertLegacyQueueJobs({
					queues,
					context,
					adapter,
					internalAdapter,
					apiVersion: DEFAULT_VERSION,
					queuePrefix: "senly",
					force: true,
				});
				expect(pausedConverted.remaining).toBe(0);
				expect(
					await queues.payment.getJob(attemptSendJobId(unsentAttempt.id)),
				).not.toBeNull();
			} finally {
				await queues.payment.resume();
			}

			const malformedClient = wrapBullRedisClient({
				defineCommand: () => {},
				get: async () => null,
				set: async () => "OK",
				runCommand: async () => "not-a-number",
				scan: async () => ["0", []],
			});
			await expect(malformedClient.pttl("any")).rejects.toThrow(
				'Unexpected PTTL reply for key "any"',
			);

			const snapshotState = async () => ({
				initIntent: (await internalAdapter.findPaymentIntentById(initIntent.id))
					?.status,
				unsentRefundSend: (
					await internalAdapter.findRefundSendState(unsentRefund.id)
				)?.send_status,
				unsentPayoutSend: (
					await internalAdapter.findPayoutSendState(unsentPayout.id)
				)?.send_status,
				c2bStatusReceiptId: (
					await internalAdapter.findPaymentReceiptByProviderTransactionId(
						"DARAJA",
						"mpesa",
						"C2B_STATUS_TX_1",
					)
				)?.id,
				c2bHeldReceiptId: (
					await internalAdapter.findPaymentReceiptByProviderTransactionId(
						"DARAJA",
						"mpesa",
						"C2B_HELD_TX_1",
					)
				)?.id,
			});

			const afterFirst = await snapshotState();
			expect(afterFirst).toEqual({
				initIntent: PaymentIntentStatus.PROCESSING,
				unsentRefundSend: ProviderRequestStatus.NOT_SENT,
				unsentPayoutSend: ProviderRequestStatus.NOT_SENT,
				c2bStatusReceiptId: c2bStatusReceipt1!.id,
				c2bHeldReceiptId: c2bHeldReceipt1!.id,
			});

			await seedAllLegacyJobs();
			const secondPass = await convertLegacyQueueJobs({
				queues,
				context,
				adapter,
				internalAdapter,
				apiVersion: DEFAULT_VERSION,
				redis: rawRedis,
				force: true,
			});
			expect(secondPass.skipped).toBe(false);
			expect(secondPass.remaining).toBe(0);
			expect(await findLegacyQueueJobs(queues.payment)).toEqual([]);

			const afterSecond = await snapshotState();
			expect(afterSecond).toEqual(afterFirst);
		}, 60_000);

		test("a legacy prompt check for a superseded prompt converts to one attempt check for that prompt", async () => {
			const { internalAdapter, adapter } = database;
			const intent = await internalAdapter.createPaymentIntent({
				customer_id: customerId,
				amount: 12_000,
				currency: "KES",
				phone_number: "254712345678",
				provider: "DARAJA",
			});
			await internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.PROCESSING },
			);
			const prompt = await openStkRound(
				{ adapter, internalAdapter, paymentRegistry: context.paymentRegistry },
				intent,
				{ dunningAttempt: null },
			);
			await internalAdapter.updatePaymentAttemptStatusIfCurrent(
				prompt.id,
				["STARTED"],
				{
					status: "PENDING",
					provider_reference: "ws_CO_SUPERSEDED_CHK_1",
					sent_at: new Date(),
				},
			);
			await internalAdapter.updatePaymentAttemptStatusIfCurrent(
				prompt.id,
				["PENDING"],
				{ status: "SUPERSEDED" },
			);
			await enqueueStkPromptChargeCheck(
				queues,
				{
					payment_intent_id: intent.id,
					checkout_request_id: "ws_CO_SUPERSEDED_CHK_1",
					provider_account_id: "default",
					attempt: 2,
				},
				{ delay: 20_000 },
			);

			await convertLegacyQueueJobs({
				queues,
				context,
				adapter,
				internalAdapter,
				apiVersion: DEFAULT_VERSION,
				redis: rawRedis,
				force: true,
			});

			expect(await findLegacyQueueJobs(queues.payment)).toEqual([]);
			const checks = (
				await queues.payment.getJobs(["waiting", "delayed", "prioritized"])
			).filter(
				(job) =>
					job?.data.type === "attempt_check" &&
					job.data.data.attempt_id === prompt.id,
			);
			expect(
				checks.map((job) => ({ id: job?.id, data: job?.data.data })),
			).toEqual([
				{
					id: attemptCheckJobId(prompt.id),
					data: { attempt_id: prompt.id, attempt: 2, network: prompt.network },
				},
			]);
		}, 60_000);
	},
);
