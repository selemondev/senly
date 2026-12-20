import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { Currency, PaymentIntentStatus, RefundStatus } from "@senly/shared";
import { Queue } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import type { ProviderCircuitBreakers } from "@/core/circuit-breaker";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { processDarajaCallback } from "@/core/providers/daraja/process";
import { issuedTransactionStatusQueryKey } from "@/core/providers/daraja/status-query";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import { createWorkers } from "@/core/queue/workers/worker.config";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createTestDarajaAdapter } from "@/test-support/daraja";
import { KES_MPESA } from "@/test-support/ledger-network";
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
const AMOUNT = 1_000;

describe.skipIf(skip !== null)(
	"refund Result jobs that exhaust their attempts (real BullMQ + Postgres)",
	() => {
		setDefaultTimeout(60_000);
		let database: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let resultQueue: Queue;
		let workers: WorkerInstances;
		let context: PaymentContext;
		const issuedQueries = new Map<string, string>();

		beforeAll(async () => {
			database = await createTestDatabase();
			redis = await createTestRedis();
			const prefix = `test-refund-result-${randomUUID().slice(0, 8)}`;
			queues = createQueues({ connection: redis.connection, prefix });
			resultQueue = new Queue(queues.payment.name, {
				connection: redis.connection,
				defaultJobOptions: { attempts: 1 },
			});
			context = partialFake<PaymentContext>({
				options: {
					version: DEFAULT_VERSION,
					redis: {
						get: async (key: string) => {
							const query = [...issuedQueries.keys()].find(
								(id) => key === issuedTransactionStatusQueryKey(id),
							);
							return query
								? { original_conversation_id: issuedQueries.get(query) }
								: null;
						},
						set: async () => {},
					},
				},
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: database.adapter,
				internalAdapter: database.internalAdapter,
				internalQueues: { payment: resultQueue },
				paymentRegistry: createTestPaymentRegistry(),
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
			workers = createWorkers({
				context,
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
			await workers.payment.waitUntilReady();
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(workers ?? {})
					.filter((worker) => worker && "close" in worker)
					.map((worker) => worker!.close()),
			);
			await resultQueue?.close();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await database?.teardown();
		});

		beforeEach(async () => {
			await database.reset();
			issuedQueries.clear();
		});

		const sentFullRefund = async () => {
			const customer = await database.internalAdapter.createCustomer({
				email: `result-${randomUUID()}@example.com`,
				first_name: "Akinyi",
				phone_number: "+254700000088",
			});
			const intent = await database.internalAdapter.createPaymentIntent({
				amount: AMOUNT,
				currency: Currency.KES,
				phone_number: "+254700000088",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			await database.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
			);
			await postLedgerGroup(
				database.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: AMOUNT,
					sourceId: stripPrefix(intent.id),
				}),
			);
			const refund = await database.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customer.id,
				amount: AMOUNT,
				currency: Currency.KES,
				provider: "DARAJA",
			});
			const originator = `oc_${randomUUID()}`;
			await database.internalAdapter.updateRefundStatusIfCurrent(
				refund.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING, provider_reference: originator },
			);
			return { refundId: refund.id, originator };
		};

		const deliverSweepResult = (originator: string) => {
			const query = `oc_query_${randomUUID()}`;
			issuedQueries.set(query, originator);
			return processDarajaCallback(context, {
				Result: {
					ResultType: 0,
					ResultCode: 0,
					ResultDesc: "The service request is processed successfully.",
					OriginatorConversationID: query,
					ConversationID: `AG_${query}`,
					TransactionID: `RVS_${query}`,
					ResultParameters: {
						ResultParameter: [
							{ Key: "ReceiptNo", Value: `RVS_${originator}` },
							{ Key: "TransactionStatus", Value: "Completed" },
							{ Key: "Amount", Value: "10" },
						],
					},
				},
			});
		};

		const findRefund = (refundId: string) =>
			database.internalAdapter.findRefundById(refundId);

		const refundLedgerRows = async (refundId: string) =>
			(
				await database.pool.query(
					"select id from ledger_entries where source_type = 'refund' and source_id = $1",
					[stripPrefix(refundId)],
				)
			).rows.length;

		const waitForSucceeded = (refundId: string) =>
			vi.waitFor(
				async () => {
					expect((await findRefund(refundId))?.status).toBe(
						RefundStatus.SUCCEEDED,
					);
				},
				{ timeout: 10_000, interval: 100 },
			);

		test("a sweep Result whose job exhausted is flagged, and the next sweep Result settles the refund", async () => {
			const { refundId, originator } = await sentFullRefund();
			const revocation = vi
				.spyOn(database.internalAdapter, "findBenefitGrantsByPaymentIntent")
				.mockRejectedValue(new Error("connection terminated"));

			try {
				await deliverSweepResult(originator);
				await vi.waitFor(
					async () => {
						expect((await findRefund(refundId))?.last_error).toMatchObject({
							code: "reversal_result_unapplied",
							agent: { retry: "none" },
						});
					},
					{ timeout: 10_000, interval: 100 },
				);
			} finally {
				revocation.mockRestore();
			}
			expect((await findRefund(refundId))?.status).toBe(
				RefundStatus.PROCESSING,
			);

			await deliverSweepResult(originator);
			await waitForSucceeded(refundId);

			expect((await findRefund(refundId))?.last_error).toBeNull();
			expect(await refundLedgerRows(refundId)).toBe(2);
			expect(await checkLedgerConservation(database.adapter)).toEqual([]);
		});

		test("2 sweep Result jobs for one reversal running at once settle the refund once", async () => {
			const { refundId, originator } = await sentFullRefund();

			await workers.payment.pause();
			const outcomes = await Promise.allSettled([
				deliverSweepResult(originator),
				deliverSweepResult(originator),
			]);
			workers.payment.resume();
			await waitForSucceeded(refundId);
			await vi.waitFor(
				async () => {
					const completed = await resultQueue.getJobs(["completed"]);
					expect(
						completed.filter((job) => job.data.data.refund_id === refundId),
					).toHaveLength(2);
				},
				{ timeout: 10_000, interval: 100 },
			);

			expect(outcomes).toMatchObject([
				{ status: "fulfilled", value: { matched: true, refund_id: refundId } },
				{ status: "fulfilled", value: { matched: true, refund_id: refundId } },
			]);
			expect(await refundLedgerRows(refundId)).toBe(2);
			expect(await checkLedgerConservation(database.adapter)).toEqual([]);
		});
	},
);
