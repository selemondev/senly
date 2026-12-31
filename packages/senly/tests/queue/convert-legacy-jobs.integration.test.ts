import { randomUUID } from "node:crypto";

import { ProviderRequestStatus } from "@senly/machines";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { PaymentIntentStatus, PayoutStatus, RefundStatus } from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { createSenly } from "@/core/init";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { openPromptRound } from "@/core/payments/attempts/attempt-rounds";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { preparePayout } from "@/core/payouts/provider";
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
	payoutCheckJobId,
	payoutSendJobId,
	receiptVerifyJobId,
	refundCheckJobId,
	refundSendJobId,
} from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import { closeRunningSenly } from "@/core/runtime/instance";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	refundFixture,
	refundNetwork,
} from "@/test-support/configured-refunds";
import { createDarajaRegistry, darajaFixtureEnv } from "@/test-support/daraja";
import { KES_MPESA } from "@/test-support/ledger-network";
import { partialFake } from "@/test-support/partial-fake";
import { routeProbe } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const createTestLogger = (): PaymentContext["logger"] => ({
	info: () => {},
	warn: () => {},
	error: () => {},
	set: () => {},
	logWarning: () => {},
	flush: async () => {},
});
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
		let receiptRegistry: ProviderRegistry;
		let refunds: Awaited<ReturnType<typeof refundFixture>>;

		let customerId: string;

		beforeAll(async () => {
			const registry = await createDarajaRegistry({
				...darajaFixtureEnv(),
				DARAJA_B2C_INITIATOR_NAME: "sender",
				DARAJA_B2C_SECURITY_CREDENTIAL: "test-credential",
			});
			refunds = await refundFixture();
			const probe = routeProbe("POST", "/payment/receipt");
			if (!probe.collect) throw new Error("Expected prompt fixture");
			const description = probe.describe();
			receiptRegistry = new ProviderRegistry(
				null,
				{},
				registry.configured,
			).register({
				...probe,
				describe: () => ({
					...description,
					networks: description.networks.map((network) => ({
						...network,
						acceptsUnsolicited: true,
					})),
				}),
				collect: {
					...probe.collect,
					lookup: async () => ({ status: "not_found" }),
				},
			});

			database = await createTestDatabase(DEFAULT_VERSION, () => registry);
			redis = await createTestRedis();
			rawRedis = new Redis({ host: redis.host, port: redis.port });
			const prefix = `test-conv-${Math.trunc(process.hrtime()[1]).toString(36)}`;
			queues = createQueues({ connection: redis.connection, prefix });

			context = partialFake<PaymentContext>({
				adapter: database.adapter,
				internalAdapter: database.internalAdapter,
				paymentRegistry: registry,
				internalQueues: queues,
				secret: INSTANCE_SECRET,
				version: DEFAULT_VERSION,
				logger: createTestLogger(),
				options: {},
			});
			const customer = await database.internalAdapter.createCustomer({
				first_name: "Amina",
				last_name: "Ochieng",
				email: `conv-${randomUUID()}@example.com`,
				phone_number: "254712345678",
			});
			customerId = customer.id;
		}, 120_000);

		afterAll(async () => {
			receiptRegistry?.shutdown();
			await refunds?.close();

			await context?.paymentRegistry.configured?.shutdown();
			context?.paymentRegistry.shutdown();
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
				provider: "daraja",
			});
			await internalAdapter.updatePaymentIntentStatusIfCurrent(
				initIntent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.PROCESSING },
			);
			const unsentAttempt = await openPromptRound(
				stores,
				{ ...initIntent, provider: "daraja" },
				{
					dunningAttempt: null,
				},
			);

			const callbackIntent = await internalAdapter.createPaymentIntent({
				customer_id: customerId,
				amount: 20_000,
				currency: "KES",
				phone_number: "254712345678",
				provider: "daraja",
			});
			await internalAdapter.updatePaymentIntentStatusIfCurrent(
				callbackIntent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.PROCESSING },
			);
			const cbAttempt = await openPromptRound(
				stores,
				{ ...callbackIntent, provider: "daraja" },
				{
					dunningAttempt: null,
				},
			);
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
				provider: "daraja",
			});
			await internalAdapter.updatePaymentIntentStatusIfCurrent(
				chargeCheckIntent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.PROCESSING },
			);
			const chargeAttempt = await openPromptRound(
				stores,
				{ ...chargeCheckIntent, provider: "daraja" },
				{
					dunningAttempt: null,
				},
			);
			await internalAdapter.updatePaymentAttemptStatusIfCurrent(
				chargeAttempt.id,
				["STARTED"],
				{
					status: "PENDING",
					provider_reference: "ws_CO_CHARGE_CHK_1",
					sent_at: new Date(),
				},
			);

			const refundStore = createInternalAdapter(adapter, {
				paymentRegistry: () => refunds.paymentRegistry,
				instanceSecret: refunds.secret,
			});
			const settledForRefund = await refundStore.createPaymentIntent({
				customer_id: customerId,
				amount: 50_000,
				currency: "KES",
				provider: refundNetwork.provider,
			});
			await refundStore.updatePaymentIntentStatusIfCurrent(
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
					currency: "KES",
					network: refundNetwork,
					sourceId: settledForRefund.id,
					amount: 50_000,
				}),
			);
			const unsentRefund = await refunds.prepare(
				{
					...context,
					internalAdapter: refundStore,
					secret: refunds.secret,
					paymentRegistry: refunds.paymentRegistry,
				},
				{
					payment_intent_id: settledForRefund.id,
					customer_id: customerId,
					amount: 10_000,
				},
			);

			const settledForRefundResult = await internalAdapter.createPaymentIntent({
				customer_id: customerId,
				amount: 40_000,
				currency: "KES",
				phone_number: "254712345678",
				provider: "daraja",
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
				provider: "daraja",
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
				...(await preparePayout(
					context,
					12000,
					"KES",
					"254712345678",
					customerId,
					false,
					false,
				)),
				customer_id: customerId,
				amount: 12_000,
				currency: "KES",
				recipient_identifier: "254712345678",
			});
			await internalAdapter.updatePayoutStatusIfCurrent(
				unsentPayout.id,
				[PayoutStatus.PENDING],
				{ status: PayoutStatus.PROCESSING },
			);

			const resultPayout = await internalAdapter.createPayout({
				provider: "daraja",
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

			const protectedC2BStatus = Object.freeze({
				TransactionType: "Pay Bill",
				TransID: "C2B_STATUS_TX_1",
				TransTime: "20261126120000",
				TransAmount: "150.00",
				BusinessShortCode: "174379",
				BillRefNumber: "INV-C2B-2",
				MSISDN: "",
				FirstName: "",
				MiddleName: "",
				LastName: "",
				msisdn_sealed:
					"sb1.E_4rMpQhGTh5_R5j.mW15Pk5eDuzOT_FP4giMiw.WYGDWrYWlsNM5Q_N",
			});
			const protectedC2BHeld = Object.freeze({
				TransactionType: "Pay Bill",
				TransID: "C2B_HELD_TX_1",
				TransTime: "20261126120500",
				TransAmount: "250.00",
				BusinessShortCode: "174379",
				BillRefNumber: "INV-C2B-3",
				MSISDN: "",
				FirstName: "",
				MiddleName: "",
				LastName: "",
				msisdn_sealed:
					"sb1.46-ZJwvllkI6LrFS.VeQdlBRQUVOVcBXjlOW1Zw.a0Iz0nqDSdVWJurB",
			});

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

				await queues.payment.add(
					"payment:initiate:DARAJA",
					Object.freeze({
						type: "payment_initiation",
						data: Object.freeze({
							payment_intent_id: initIntent.id,
							provider: "daraja",
							provider_account_id: "default",
							amount: 10_000,
							currency: "KES",
							initiation_attempt: unsentAttempt.id,
						}),
					}),
				);
				await queues.payment.add(
					"payment:status_check:DARAJA",
					Object.freeze({
						type: "status_check",
						data: Object.freeze({
							payment_intent_id: callbackIntent.id,
							provider: "daraja",
							provider_account_id: "default",
							provider_transaction_id: "ws_CO_LEGACY_CB_1",
							attempt: 1,
							max_attempts: 3,
						}),
					}),
				);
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
				await queues.payment.add(
					"refund:initiate:DARAJA",
					Object.freeze({
						type: "refund_initiation",
						data: Object.freeze({
							refund_id: unsentRefund.id,
							provider: "shop",
							provider_account_id: "default",
						}),
					}),
				);
				await queues.payment.add(
					"refund:reversal_status_check",
					Object.freeze({
						type: "refund_reversal_status_check",
						data: Object.freeze({
							refund_id: unsentRefund.id,
						}),
					}),
				);
				await queues.payment.add(
					"payout:initiate:DARAJA",
					Object.freeze({
						type: "payout_initiation",
						data: Object.freeze({
							payout_id: unsentPayout.id,
							provider: "daraja",
							provider_account_id: "default",
						}),
					}),
				);
				await queues.payment.add(
					"payout:status_check",
					Object.freeze({
						type: "payout_status_check",
						data: Object.freeze({
							payout_id: unsentPayout.id,
						}),
					}),
				);
				await queues.payment.add(
					"payment:c2b_verify:DARAJA",
					Object.freeze({
						type: "c2b_confirmation_verification",
						data: Object.freeze({
							transaction_id: "C2B_PULL_TX_1",
							transaction_time: "20261126115500",
							amount: 10_000,
							business_short_code: "174379",
							bill_ref_number: "INV-C2B-1",
							attempt: 1,
						}),
					}),
					{ delay: 30_000 },
				);
				await queues.payment.add(
					"payment:c2b_status_verify:DARAJA",
					Object.freeze({
						type: "c2b_transaction_status_verification",
						data: Object.freeze({
							transaction_id: "C2B_STATUS_TX_1",
							attempt: 1,
							confirmation: protectedC2BStatus,
						}),
					}),
					{ delay: 45_000 },
				);
				await queues.payment.add(
					"payment:c2b_held:DARAJA",
					Object.freeze({
						type: "c2b_held_confirmation",
						data: Object.freeze({
							transaction_id: "C2B_HELD_TX_1",
							confirmation: protectedC2BHeld,
						}),
					}),
				);
				await queues.payment.add(
					"payment:stk_receipt_verify:DARAJA",
					Object.freeze({
						type: "stk_receipt_verification",
						data: Object.freeze({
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
						}),
					}),
					{ delay: 60_000 },
				);
				await queues.payment.add(
					"payment:stk_prompt_charge_check:DARAJA",
					Object.freeze({
						type: "stk_prompt_charge_check",
						data: Object.freeze({
							payment_intent_id: chargeCheckIntent.id,
							checkout_request_id: "ws_CO_CHARGE_CHK_1",
							provider_account_id: "default",
							attempt: 1,
						}),
					}),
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

			const liveCallbackJob = await queues.payment.add(
				"payment:callback:DARAJA",
				Object.freeze({
					type: "callback",
					data: Object.freeze({
						provider: "DARAJA",
						provider_account_id: "default",
						payment_intent_id: callbackIntent.id,
						provider_transaction_id: "ws_CO_LEGACY_CB_1",
						provider_event_id: "evt_legacy_cb_1",
						provider_event_payload_hash: "hash_cb_1",
						provider_receipt_number: "STK_CB_RCPT_1",
						amount: 20_000,
						result_code: 0,
						result_description:
							"The service request is processed successfully.",
						receipt_verified: true,
					}),
				}),
			);
			const liveRefundResultJob = await queues.payment.add(
				"refund:result:DARAJA",
				Object.freeze({
					type: "refund_result",
					data: Object.freeze({
						refund_id: resultRefund.id,
						provider: "DARAJA",
						provider_account_id: "default",
						provider_event_id: "evt_legacy_ref_1",
						provider_event_payload_hash: "hash_ref_1",
						result_code: 0,
						result_description:
							"The service request is processed successfully.",
						provider_transaction_id: "REV_TX_1",
						reversed_amount: 10_000,
					}),
				}),
			);
			const livePayoutResultJob = await queues.payment.add(
				"payout:result:DARAJA",
				Object.freeze({
					type: "payout_result",
					data: Object.freeze({
						payout_id: resultPayout.id,
						provider: "DARAJA",
						provider_account_id: "default",
						provider_event_id: "evt_legacy_po_1",
						provider_event_payload_hash: "hash_po_1",
						source: "result",
						result_code: 0,
						result_description:
							"The service request is processed successfully.",
						provider_transaction_id: "B2C_TX_1",
						paid_amount: 18_000,
					}),
				}),
			);

			const results = [
				liveCallbackJob,
				liveRefundResultJob,
				livePayoutResultJob,
			];
			for (const job of results) {
				await expect(
					convertLegacyQueueJobs({
						queues,
						context,
						adapter,
						internalAdapter,
						apiVersion: DEFAULT_VERSION,
						queuePrefix: "senly",
					}),
				).rejects.toThrow(/drain/i);
				expect((await queues.payment.getJob(job.id!))?.data).toEqual(job.data);
				expect(await rawRedis.get(LEGACY_CONVERSION_MARKER_KEY)).toBeNull();
				await job.remove();
			}
			for (const payload of [
				Object.freeze({
					type: "payment_initiation",
					data: Object.freeze({
						payment_intent_id: initIntent.id,
						provider: "daraja",
						provider_account_id: "default",
						amount: 10000,
						currency: "KES",
						initiation_attempt: "stale-round",
					}),
				}),
				Object.freeze({
					type: "refund_initiation",
					data: Object.freeze({
						refund_id: resultRefund.id,
						provider: "daraja",
						provider_account_id: "default",
					}),
				}),
				Object.freeze({
					type: "payout_initiation",
					data: Object.freeze({
						payout_id: resultPayout.id,
						provider: "daraja",
						provider_account_id: "default",
					}),
				}),
			]) {
				const job = await queues.payment.add("legacy", payload);
				await expect(
					convertLegacyQueueJobs({
						queues,
						context,
						adapter,
						internalAdapter,
						apiVersion: DEFAULT_VERSION,
						queuePrefix: "senly",
					}),
				).rejects.toThrow(/review/i);
				expect((await queues.payment.getJob(job.id!))?.data).toEqual(payload);
				expect(
					await queues.payment.getJob(attemptSendJobId(unsentAttempt.id)),
				).toBeUndefined();
				expect(
					await queues.payment.getJob(refundSendJobId(resultRefund.id)),
				).toBeUndefined();
				expect(
					await queues.payment.getJob(payoutSendJobId(resultPayout.id)),
				).toBeUndefined();
				await job.remove();
			}
			await seedAllLegacyJobs();
			const beforeConversion = await findLegacyQueueJobs(queues.payment);
			expect(beforeConversion.length).toBeGreaterThanOrEqual(13);
			const firstPass = await convertLegacyQueueJobs({
				queues,
				context: { ...context, paymentRegistry: receiptRegistry },
				adapter,
				internalAdapter,
				apiVersion: DEFAULT_VERSION,
				queuePrefix: "senly",
			});
			expect(firstPass.skipped).toBe(false);
			expect(firstPass.remaining).toBe(0);
			expect(firstPass.copiedKeys).toBeGreaterThanOrEqual(2);
			expect(await findLegacyQueueJobs(queues.payment)).toEqual([]);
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
				"tenant-a:queue:legacy_conversion:v2",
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
					"daraja",
					"mpesa",
					"C2B_PULL_TX_1",
				);
			const c2bStatusReceipt1 =
				await internalAdapter.findPaymentReceiptByProviderTransactionId(
					"daraja",
					"mpesa",
					"C2B_STATUS_TX_1",
				);
			const c2bHeldReceipt1 =
				await internalAdapter.findPaymentReceiptByProviderTransactionId(
					"daraja",
					"mpesa",
					"C2B_HELD_TX_1",
				);
			const stkVerifyReceipt1 =
				await internalAdapter.findPaymentReceiptByProviderTransactionId(
					"daraja",
					"mpesa",
					"STK_VERIFY_RCPT_1",
				);

			expect(c2bPullReceipt1).toMatchObject({
				status: "DETECTED",
				amount: 10000,
				currency: "KES",
				account: "174379",
			});
			expect(c2bStatusReceipt1?.amount).toBe(15000);
			expect(c2bHeldReceipt1?.amount).toBe(25000);
			expect(stkVerifyReceipt1?.amount).toBe(20000);
			expect(
				(await queues.payment.getJob(attemptCheckJobId(cbAttempt.id)))?.data,
			).toMatchObject({
				type: "attempt_check",
				data: { attempt_id: cbAttempt.id, attempt: 1 },
			});
			expect(c2bStatusReceipt1?.status).toBe("DETECTED");
			expect(c2bStatusReceipt1?.payer_phone_number).toBe("254799000111");
			expect(c2bHeldReceipt1?.status).toBe("DETECTED");
			expect(c2bHeldReceipt1?.payer_phone_number).toBe("254799000222");
			expect(stkVerifyReceipt1?.status).toBe("DETECTED");

			expect(
				await queues.payment.getJob(attemptSendJobId(unsentAttempt.id)),
			).toBeDefined();
			expect(
				await queues.payment.getJob(attemptCheckJobId(chargeAttempt.id)),
			).toBeDefined();
			expect(
				await queues.payment.getJob(refundSendJobId(unsentRefund.id)),
			).toBeDefined();
			expect(
				await queues.payment.getJob(refundCheckJobId(unsentRefund.id)),
			).toBeDefined();
			expect(
				await queues.payment.getJob(payoutSendJobId(unsentPayout.id)),
			).toBeDefined();
			expect(
				await queues.payment.getJob(payoutCheckJobId(unsentPayout.id)),
			).toBeDefined();
			expect(
				await queues.payment.getJob(receiptVerifyJobId(c2bPullReceipt1!.id)),
			).toBeDefined();
			expect(
				await queues.payment.getJob(receiptVerifyJobId(c2bStatusReceipt1!.id)),
			).toBeDefined();
			expect(
				await queues.payment.getJob(receiptVerifyJobId(c2bHeldReceipt1!.id)),
			).toBeDefined();
			expect(
				await queues.payment.getJob(receiptVerifyJobId(stkVerifyReceipt1!.id)),
			).toBeDefined();

			await queues.payment.pause();
			try {
				const pausedJobId = `pay-init-paused-${initIntent.id}`;
				await queues.payment.add(
					"payment:initiate:DARAJA",
					{
						type: "payment_initiation",
						data: {
							payment_intent_id: initIntent.id,
							provider: "daraja",
							provider_account_id: "default",
							amount: 10_000,
							currency: "KES",
							initiation_attempt: unsentAttempt.id,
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
				).toBeDefined();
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
						"daraja",
						"mpesa",
						"C2B_STATUS_TX_1",
					)
				)?.id,
				c2bHeldReceiptId: (
					await internalAdapter.findPaymentReceiptByProviderTransactionId(
						"daraja",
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

			await rawRedis.set("provider:daraja:oauth:token", "refreshed");
			await seedAllLegacyJobs();
			const secondPass = await convertLegacyQueueJobs({
				queuePrefix: "senly",
				queues,
				context: { ...context, paymentRegistry: receiptRegistry },
				adapter,
				internalAdapter,
				apiVersion: DEFAULT_VERSION,
				redis: rawRedis,
			});
			expect(secondPass.skipped).toBe(false);
			expect(secondPass.remaining).toBe(0);
			expect(await rawRedis.get("provider:daraja:oauth:token")).toBe(
				"refreshed",
			);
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
				provider: "daraja",
			});
			await internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.PROCESSING },
			);
			const prompt = await openPromptRound(
				{ adapter, internalAdapter, paymentRegistry: context.paymentRegistry },
				{ ...intent, provider: "daraja" },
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
			await queues.payment.add(
				"payment:stk_prompt_charge_check:DARAJA",
				Object.freeze({
					type: "stk_prompt_charge_check",
					data: Object.freeze({
						payment_intent_id: intent.id,
						checkout_request_id: "ws_CO_SUPERSEDED_CHK_1",
						provider_account_id: "default",
						attempt: 2,
					}),
				}),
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
		test("a completed payout result never queues a second payout", async () => {
			const payout = await database.internalAdapter.createPayout({
				provider: "daraja",
				customer_id: customerId,
				amount: 18000,
				currency: "KES",
				recipient_identifier: "254712345678",
				originator_conversation_id: randomUUID(),
			});
			await database.internalAdapter.updatePayoutStatusIfCurrent(
				payout.id,
				[PayoutStatus.PENDING],
				{ status: PayoutStatus.PROCESSING },
			);
			await database.internalAdapter.updatePayoutStatusIfCurrent(
				payout.id,
				[PayoutStatus.PROCESSING],
				{
					status: PayoutStatus.SUCCEEDED,
					succeeded_at: new Date(),
					provider_reference: "txn-123",
				},
			);
			const job = await queues.payment.add(
				"payout:result:DARAJA",
				Object.freeze({
					type: "payout_result",
					data: Object.freeze({
						payout_id: payout.id,
						provider: "daraja",
						provider_account_id: "default",
						provider_transaction_id: "txn-123",
						result_code: 0,
						paid_amount: 18000,
					}),
				}),
			);
			await convertLegacyQueueJobs({
				queues,
				context,
				adapter: database.adapter,
				internalAdapter: database.internalAdapter,
				apiVersion: DEFAULT_VERSION,
				redis: rawRedis,
				queuePrefix: "terminal",
			});
			expect(await queues.payment.getJob(job.id!)).toBeUndefined();
			expect(
				await queues.payment.getJob(payoutSendJobId(payout.id)),
			).toBeUndefined();
			expect(await rawRedis.get(legacyConversionMarkerKey("terminal"))).toBe(
				"1",
			);
			const conflict = await queues.payment.add(
				"payout:result:DARAJA",
				Object.freeze({
					type: "payout_result",
					data: Object.freeze({
						payout_id: payout.id,
						provider: "daraja",
						provider_account_id: "default",
						provider_transaction_id: "txn-other",
						result_code: 0,
						paid_amount: 18000,
					}),
				}),
			);
			try {
				await expect(
					convertLegacyQueueJobs({
						queues,
						context,
						adapter: database.adapter,
						internalAdapter: database.internalAdapter,
						apiVersion: DEFAULT_VERSION,
						queuePrefix: "terminal",
					}),
				).rejects.toThrow(/review/i);
				expect((await queues.payment.getJob(conflict.id!))?.data).toEqual(
					conflict.data,
				);
				expect(
					await queues.payment.getJob(payoutSendJobId(payout.id)),
				).toBeUndefined();
			} finally {
				if (await queues.payment.getJob(conflict.id!)) await conflict.remove();
			}
		});

		test("a configured prompt cannot accept legacy receipts without independent transaction lookup", async () => {
			for (const data of [
				Object.freeze({
					type: "c2b_confirmation_verification",
					data: {
						transaction_id: "NO_LOOKUP_C2B",
						amount: 1200,
						business_short_code: "174379",
					},
				}),
				Object.freeze({
					type: "stk_receipt_verification",
					data: {
						callback: {
							provider_receipt_number: "NO_LOOKUP_STK",
							payment_intent_id: randomUUID(),
							provider_account_id: "174379",
							amount: 1200,
						},
					},
				}),
			]) {
				const job = await queues.payment.add("legacy", data);
				try {
					await expect(
						convertLegacyQueueJobs({
							queues,
							context,
							adapter: database.adapter,
							internalAdapter: database.internalAdapter,
							apiVersion: DEFAULT_VERSION,
							queuePrefix: "missinglookup",
						}),
					).rejects.toThrow(/review/i);
					expect((await queues.payment.getJob(job.id!))?.data).toEqual(data);
					const transaction =
						"transaction_id" in data.data
							? data.data.transaction_id
							: data.data.callback.provider_receipt_number;
					expect(
						await database.internalAdapter.findPaymentReceiptByProviderTransactionId(
							"daraja",
							"mpesa",
							transaction,
						),
					).toBeNull();
				} finally {
					if (await queues.payment.getJob(job.id!)) await job.remove();
				}
			}
		});
		test("startup refuses an unresolved legacy receipt before a worker can consume it", async () => {
			const old = await createTestRedis();
			const client = new Redis({ host: old.host, port: old.port });
			const active = createQueues({
				connection: old.connection,
				prefix: "senly",
			});
			try {
				vi.stubEnv("NODE_ENV", "development");
				vi.stubEnv("SENLY_STUDIO", "");
				vi.stubEnv("SENLY_SECRET", INSTANCE_SECRET);
				await client.set("senly:queue:legacy_conversion:v1", "1");
				const data = Object.freeze({
					type: "stk_receipt_verification",
					data: { callback: { provider_receipt_number: "do-not-expose" } },
				});
				const job = await active.payment.add(
					"payment:stk_receipt_verify:DARAJA",
					data,
				);
				const billing = createSenly({
					version: DEFAULT_VERSION,
					baseURL: "https://merchant.example",
					database: () => database.adapter,
					redis: ioRedisAdapter({ client }),
					providers: {},
					mode: "test",
					telemetry: { enabled: false },
				});
				await expect(billing.$context).rejects.toThrow(/review/i);
				expect((await active.payment.getJob(job.id!))?.data).toEqual(data);
				expect(await active.payment.getJobState(job.id!)).toBe("waiting");
				expect(await client.get(LEGACY_CONVERSION_MARKER_KEY)).toBeNull();
			} finally {
				await closeRunningSenly();
				vi.unstubAllEnvs();
				await Promise.allSettled(Object.values(active).map((q) => q?.close()));
				client.disconnect();
				await old.teardown();
			}
		}, 60000);

		test.each([
			[
				"c2b_held_confirmation",
				{
					confirmation: {
						TransID: "paid-secret",
						TransAmount: "1.23",
						msisdn_sealed: "unopenable",
					},
				},
			],
			[
				"c2b_transaction_status_verification",
				{
					transaction_id: "another",
					confirmation: { TransID: "paid-secret", TransAmount: "1.23" },
				},
			],

			[
				"stk_receipt_verification",
				{
					callback: {
						payment_intent_id: "pi_01a13180-f046-7ed4-968b-28aff8815cfc",
						provider_account_id: "default",
						provider_receipt_number: "paid-secret",
						amount: 0,
					},
				},
			],
			[
				"stk_receipt_verification",
				{
					callback: {
						payment_intent_id: "pi_01a13180-f046-7ed4-968b-28aff8815cfc",
						provider_account_id: "default",
						amount: 100,
					},
				},
			],
			["stk_prompt_charge_check", { attempt: 2 }],
			["payment_initiation", {}],
			["refund_initiation", null],
			["payout_status_check", {}],
			[
				"c2b_held_confirmation",
				{ confirmation: { TransID: "paid-secret", TransAmount: "1.234" } },
			],
		] as const)(
			"retains an invalid %s for review and omits its payload from the error",
			async (type, data) => {
				const job = await queues.payment.add(
					"legacy",
					Object.freeze({ type, data }),
				);
				try {
					const migrate = convertLegacyQueueJobs({
						queues,
						context,
						adapter: database.adapter,
						internalAdapter: database.internalAdapter,
						apiVersion: DEFAULT_VERSION,
						redis: rawRedis,
						force: true,
						queuePrefix: "invalid",
					});
					await expect(migrate).rejects.toThrow(/review/i);
					await expect(migrate).rejects.not.toThrow(/paid-secret/);
					expect((await queues.payment.getJob(job.id!))?.data).toEqual({
						type,
						data,
					});
					expect(
						await rawRedis.get(legacyConversionMarkerKey("invalid")),
					).toBeNull();
				} finally {
					await job.remove();
				}
			},
		);
	},
);
