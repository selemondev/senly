import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { Currency, PaymentIntentStatus, RefundStatus } from "@senly/shared";
import { QueueEvents, Worker } from "bullmq";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import type { ProviderCircuitBreakers } from "@/core/circuit-breaker";
import { stripPrefix } from "@/core/db/utils";
import {
	AWAITING_RECEIPT_SINCE,
	sumRefundAmountHeld,
} from "@/core/payments/refund-reversal-claim";
import { DarajaProviderError } from "@/core/providers/daraja/client";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleRefundInitiation } from "@/core/queue/workers/refunds";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import { createWorkers } from "@/core/queue/workers/worker.config";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createPassThroughBreakers,
	createTestDarajaAdapter,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();
const logger = {
	debug: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};

const paymentRegistry = createTestPaymentRegistry();

describe.skipIf(skip !== null)(
	"refund status sweep (real BullMQ + Postgres)",
	() => {
		setDefaultTimeout(60_000);
		let database: TestDatabase;
		let redis: TestRedis;
		let queues: ReturnType<typeof createQueues>;
		let workers: WorkerInstances;
		let paymentEvents: QueueEvents;

		beforeAll(async () => {
			database = await createTestDatabase();
			redis = await createTestRedis();
			const prefix = `test-refund-sweep-${Math.trunc(process.hrtime()[1]).toString(36)}`;
			queues = createQueues({ connection: redis.connection, prefix });
			workers = createWorkers({
				context: partialFake<PaymentContext>({
					logger,
					options: {},
					paymentRegistry,
				}),
				connection: redis.connection,
				prefix,
				adapter: database.adapter,
				internalAdapter: database.internalAdapter,
				darajaAdapter: createTestDarajaAdapter({}),
				breakers: partialFake<ProviderCircuitBreakers>({}),
				queues,
				apiVersion: DEFAULT_VERSION,
				webhookSecret: "test_webhook_secret",
			});
			paymentEvents = new QueueEvents(queues.payment.name, {
				connection: redis.connection,
			});
			await paymentEvents.waitUntilReady();
			await workers.payment.waitUntilReady();
			await workers.payment.pause();
		}, 120_000);

		afterAll(async () => {
			await paymentEvents?.close();
			await Promise.allSettled(
				Object.values(workers ?? {})
					.filter((worker) => worker && "close" in worker)
					.map((worker) => worker!.close()),
			);
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await database?.teardown();
		});

		beforeEach(async () => {
			await database.reset();
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		let seededCustomers = 0;
		const staleProcessingRefund = async (
			providerMetadata: Record<string, string | number | boolean> | null,
		) => {
			seededCustomers += 1;
			const customer = await database.internalAdapter.createCustomer({
				email: `sweep-${randomUUID()}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547001${String(seededCustomers).padStart(5, "0")}`,
			});
			const intent = await database.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: "+254700000077",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const refund = await database.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customer.id,
				amount: 1_000,
				currency: Currency.KES,
				provider: "DARAJA",
			});
			await database.pool.query(
				`update refunds set status = 'PROCESSING', provider_metadata = $2,
				   updated_at = now() - interval '2 hours' where id = $1`,
				[stripPrefix(refund.id), providerMetadata],
			);
			return refund.id;
		};

		const runSweep = async () => {
			await workers.payment.resume();
			try {
				const job = await queues.payment.add("refund-status-sweep", {
					type: "refund_status_sweep",
				});
				// SAFETY: refund_status_sweep worker returns numeric counter fields.
				return (await job.waitUntilFinished(paymentEvents)) as Record<
					string,
					number
				>;
			} finally {
				await workers.payment.pause();
			}
		};

		test("re-queues a PROCESSING refund whose reversal was never sent", async () => {
			const refundId = await staleProcessingRefund(null);

			const result = await runSweep();
			const job = await queues.payment.getJob(`refund-send-${refundId}`);

			expect(result).toMatchObject({ candidates: 1, reenqueued: 1 });
			expect(job?.data).toEqual({
				type: "refund_send",
				data: {
					refund_id: refundId,
				},
			});
		});

		test("queues a lost receipt lookup again for a refund that waits for its payment receipt", async () => {
			const refundId = await staleProcessingRefund({
				awaiting_receipt: true,
				receipt_lookup_attempts: 2,
			});

			const result = await runSweep();
			const job = await queues.payment.getJob(`refund-send-${refundId}`);

			expect(result).toMatchObject({ receiptRequeued: 1, reenqueued: 0 });
			expect(job?.data).toEqual({
				type: "refund_send",
				data: {
					refund_id: refundId,
				},
			});
		});

		test("fails a refund whose send job was lost once its receipt wait passes 48 hours, and leaves a sent reversal alone", async () => {
			const waitedSince = Date.now() - 49 * 60 * 60_000;
			const lostId = await staleProcessingRefund({
				awaiting_receipt: true,
				[AWAITING_RECEIPT_SINCE]: waitedSince,
			});
			const sentId = await staleProcessingRefund({
				awaiting_receipt: true,
				[AWAITING_RECEIPT_SINCE]: waitedSince,
			});
			await database.pool.query(
				"update refunds set send_status = 'answered', sent_at = now() where id = $1",
				[stripPrefix(sentId)],
			);

			const first = await runSweep();
			const second = await runSweep();

			const lost = await database.internalAdapter.findRefundById(lostId);
			const sent = await database.internalAdapter.findRefundById(sentId);
			const failedEvents = await database.pool.query<{ count: string }>(
				"select count(*) as count from events where type = 'refund.failed' and object_id in ($1, $2)",
				[lostId, stripPrefix(lostId)],
			);
			expect({
				first: first.receiptExpired,
				second: second.receiptExpired,
				lostStatus: lost?.status,
				lostError: lost?.last_error?.code,
				lostEvents: Number(failedEvents.rows[0]?.count),
				held: await sumRefundAmountHeld(
					database.internalAdapter,
					lost!.payment_intent_id,
				),
				sentStatus: sent?.status,
			}).toEqual({
				first: 1,
				second: 0,
				lostStatus: RefundStatus.FAILED,
				lostError: "reversal_receipt_not_found",
				lostEvents: 1,
				held: 0,
				sentStatus: RefundStatus.PROCESSING,
			});
			expect(await queues.payment.getJob(`refund-send-${lostId}`)).toBeFalsy();
		});

		test("leaves a waiting receipt lookup that is still queued untouched", async () => {
			const refundId = await staleProcessingRefund({
				awaiting_receipt: true,
				receipt_lookup_attempts: 1,
			});
			const jobId = `refund-send-${refundId}`;
			await queues.payment.add(
				`refund:send:${refundId}`,
				{
					type: "refund_send",
					data: {
						refund_id: refundId,
					},
				},
				{ jobId, delay: 15 * 60_000 },
			);

			await runSweep();

			expect(await queues.payment.getJobState(jobId)).toBe("delayed");
			expect(
				(await queues.payment.getJobs(["waiting", "delayed"])).filter(
					(job) => job.data?.data?.refund_id === refundId,
				),
			).toHaveLength(1);
		});

		test("replaces a receipt lookup that failed during an outage", async () => {
			const refundId = await staleProcessingRefund({
				awaiting_receipt: true,
				receipt_lookup_attempts: 1,
			});
			const jobId = `refund-send-${refundId}`;
			await queues.payment.drain(true);
			await queues.payment.add(
				`refund:send:${refundId}`,
				{
					type: "refund_send",
					data: {
						refund_id: refundId,
					},
				},
				{ jobId, attempts: 1 },
			);
			const outage = new Worker(queues.payment.name, undefined, {
				connection: redis.connection,
				prefix: queues.payment.opts.prefix,
			});
			try {
				const token = randomUUID();
				const claimed = await outage.getNextJob(token);
				await claimed!.moveToFailed(new Error("database down"), token, false);
			} finally {
				await outage.close();
			}
			const failed = await queues.payment.getJob(jobId);

			const result = await runSweep();
			const replaced = await queues.payment.getJob(jobId);

			expect({
				before: failed?.failedReason,
				swept: result,
				after: replaced?.failedReason ?? null,
				newer: (replaced?.timestamp ?? 0) > (failed?.timestamp ?? 0),
			}).toEqual({
				before: "database down",
				swept: expect.objectContaining({ receiptRequeued: 1 }),
				after: null,
				newer: true,
			});
		});

		test("never re-queues a refund whose reversal request was recorded", async () => {
			const refundId = await staleProcessingRefund({
				reversal_requested_at_ms: Date.now() - 2 * 60 * 60_000,
			});

			const result = await runSweep();

			expect(result.reenqueued).toBe(0);
			expect(
				await queues.payment.getJob(`refund-init-${refundId}`),
			).toBeFalsy();
			expect(
				(await database.internalAdapter.findRefundById(refundId))?.status,
			).toBe(RefundStatus.PROCESSING);
		});

		test.each(["sent", "outcome_unknown", "answered", "exhausted"])(
			"recovers a %s reversal missing its request marker using the original send time",
			async (status) => {
				const refundId = await staleProcessingRefund({ processing_attempt: 2 });
				const sentAt = new Date(Date.now() - 25 * 60 * 60_000);
				await database.pool.query(
					"update refunds set send_status = $2, sent_at = $3 where id = $1",
					[stripPrefix(refundId), status, sentAt],
				);

				expect(await runSweep()).toMatchObject({
					reenqueued: 0,
					unconfirmed: 1,
				});
				expect(
					await database.internalAdapter.findRefundById(refundId),
				).toMatchObject({
					status: RefundStatus.PROCESSING,
					last_error: { code: "reversal_unconfirmed" },
					provider_metadata: {
						processing_attempt: 2,
						reversal_requested_at_ms: sentAt.getTime(),
						initiation_outcome: "unknown",
					},
				});
				expect(
					await queues.payment.getJob(`refund-send-${refundId}`),
				).toBeFalsy();
				await database.pool.query(
					"update refunds set updated_at = now() - interval '2 hours' where id = $1",
					[stripPrefix(refundId)],
				);
				expect(await runSweep()).toMatchObject({
					reenqueued: 0,
					unconfirmed: 0,
				});
			},
		);

		test("flags a sent reversal with no reference after 24 hours, once", async () => {
			const refundId = await staleProcessingRefund({
				reversal_requested_at_ms: Date.now() - 25 * 60 * 60_000,
			});

			const first = await runSweep();
			const flagged = await database.internalAdapter.findRefundById(refundId);
			const second = await runSweep();

			expect(first).toMatchObject({ reenqueued: 0, unconfirmed: 1 });
			expect(second).toMatchObject({ unconfirmed: 0 });
			expect(flagged?.status).toBe(RefundStatus.PROCESSING);
			expect(flagged?.last_error).toMatchObject({
				code: "reversal_unconfirmed",
				agent: { retry: "none" },
			});
			expect(
				await queues.payment.getJob(`refund-init-${refundId}`),
			).toBeFalsy();
		});

		test("flags an unknown-outcome reversal after 24 hours when its refund first waited for the receipt", async () => {
			const customer = await database.internalAdapter.createCustomer({
				email: `sweep-${randomUUID()}@example.com`,
				first_name: "Akinyi",
				phone_number: "+254700000078",
			});
			const intent = await database.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: "+254700000078",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const checkoutRequestId = `ws_CO_${randomUUID()}`;
			await database.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: checkoutRequestId,
					provider_metadata: { checkout_request_id: checkoutRequestId },
					completed_at: new Date(),
				},
			);
			const refund = await database.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customer.id,
				amount: 1_000,
				currency: Currency.KES,
				provider: "DARAJA",
			});
			await database.pool.query(
				`update refunds set status = 'PROCESSING' where id = $1`,
				[stripPrefix(refund.id)],
			);
			const initiate = () =>
				handleRefundInitiation(
					{
						refund_id: refund.id,
						provider: "DARAJA",
						provider_account_id: "600000",
					},
					partialFake<PaymentContext>({
						logger,
						options: {},
						internalQueues: queues,
						paymentRegistry,
					}),
					database.internalAdapter,
					database.adapter,
					DEFAULT_VERSION,
					createPassThroughBreakers(),
					testDarajaAdapterFor({}),
				);

			await initiate();
			await database.internalAdapter.updatePaymentIntent(intent.id, {
				provider_metadata: {
					checkout_request_id: checkoutRequestId,
					provider_receipt_number: "RCPT_SWEEP",
				},
			});
			vi.spyOn(paymentRegistry, "adapter").mockReturnValue(
				createTestDarajaAdapter({
					reversalRequest: async () =>
						DarajaProviderError("500.003.1001", 503, "Daraja error"),
				}),
			);
			await initiate();
			await database.pool.query(
				`update refunds
				    set provider_metadata = jsonb_set(provider_metadata, '{reversal_requested_at_ms}', to_jsonb($2::bigint)),
				        updated_at = now() - interval '2 hours'
				  where id = $1`,
				[stripPrefix(refund.id), Date.now() - 25 * 60 * 60_000],
			);

			const result = await runSweep();
			const flagged = await database.internalAdapter.findRefundById(refund.id);

			expect(result).toMatchObject({ reenqueued: 0, unconfirmed: 1 });
			expect(flagged?.status).toBe(RefundStatus.PROCESSING);
			expect(flagged?.last_error).toMatchObject({
				code: "reversal_unconfirmed",
			});
		});

		test("never re-queues a refund stored with an unknown outcome and no request marker, and flags it after 24 hours", async () => {
			const recent = await staleProcessingRefund({
				initiation_outcome: "unknown",
			});
			const old = await staleProcessingRefund({
				awaiting_receipt: true,
				initiation_outcome: "unknown",
			});
			await database.pool.query(
				`update refunds set created_at = now() - interval '25 hours' where id = $1`,
				[stripPrefix(old)],
			);

			const result = await runSweep();
			const flagged = await database.internalAdapter.findRefundById(old);

			expect(result).toMatchObject({
				candidates: 2,
				reenqueued: 0,
				unconfirmed: 1,
			});
			expect(await queues.payment.getJob(`refund-init-${recent}`)).toBeFalsy();
			expect(await queues.payment.getJob(`refund-init-${old}`)).toBeFalsy();
			expect(flagged?.last_error).toMatchObject({
				code: "reversal_unconfirmed",
			});
		});

		test("reaches a refund with a reference behind more than a batch of refunds it cannot act on", async () => {
			const requestedAt = Date.now() - 60 * 60_000;
			const blocked: string[] = [];
			for (let seeded = 0; seeded < 101; seeded += 1) {
				blocked.push(
					await staleProcessingRefund({
						reversal_requested_at_ms: requestedAt,
					}),
				);
			}
			await database.pool.query(
				`update refunds set updated_at = now() - interval '3 hours' where id = any($1)`,
				[blocked.map(stripPrefix)],
			);
			const referenced = await staleProcessingRefund({
				reversal_requested_at_ms: requestedAt,
			});
			await database.pool.query(
				`update refunds set provider_reference = 'AG_REF_1' where id = $1`,
				[stripPrefix(referenced)],
			);

			const first = await runSweep();
			const second = await runSweep();
			const reached = await database.internalAdapter.findRefundById(referenced);

			expect(first).toMatchObject({
				candidates: 100,
				queried: 0,
				queryFailed: 0,
			});
			expect(second.candidates).toBe(2);
			expect((second.queried ?? 0) + (second.queryFailed ?? 0)).toBe(1);
			expect(reached?.provider_metadata).toMatchObject({
				reconciliation: {
					pending: true,
					reason: "reversal_result_not_received",
				},
			});
		});
	},
);
