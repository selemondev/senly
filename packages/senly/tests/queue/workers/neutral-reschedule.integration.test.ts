import { Currency, PaymentIntentStatus } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { PaymentProviderAdapter } from "@/core/payments/contract";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { bullmq, loadBullmq } from "@/core/queue/bullmq";
import {
	attemptCheckJobId,
	enqueueAttemptCheckJob,
	enqueueReceiptVerifyJob,
	receiptVerifyJobId,
} from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handleAttemptCheck,
	type NeutralJobDependencies,
} from "@/core/queue/workers/neutral-payment-jobs";
import { handleReceiptVerify } from "@/core/queue/workers/neutral-receipts";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentContext,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	PaymentJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const skipRedis = redisUnavailableReason();

const createTestLogger = (): PaymentContext["logger"] => ({
	info: () => {},
	warn: () => {},
	error: () => {},
	set: () => {},
	logWarning: () => {},
	flush: async () => {},
});

const waitFor = async (
	predicate: () => boolean,
	timeoutMs = 10_000,
): Promise<void> => {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) {
			throw new Error(`Condition did not become true within ${timeoutMs}ms`);
		}
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
};

type StoredIntent = NonNullable<
	Awaited<ReturnType<InternalAdapter["updatePaymentIntentStatusIfCurrent"]>>
>;

describe.skipIf(skipRedis !== null)(
	"neutral BullMQ in-place self-rescheduling (real BullMQ + Redis)",
	() => {
		let redis: TestRedis;
		let queues: InternalQueues;

		beforeAll(async () => {
			await loadBullmq();
			redis = await createTestRedis();
			const prefix = `test-resched-${Math.trunc(process.hrtime()[1]).toString(36)}`;
			queues = createQueues({ connection: redis.connection, prefix });
		}, 60_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue?.close()),
			);
			await redis?.teardown();
		});

		test("attempt_check and receipt_verify reschedule in-place with the same jobId and advance through steps", async () => {
			const attemptSteps: number[] = [];
			const receiptSteps: number[] = [];
			const settledTime = new Date();

			const adapter: PaymentProviderAdapter = {
				id: "DARAJA",
				describe: () => ({
					networks: [
						{
							id: "mpesa",
							slug: "mpesa",
							name: "M-PESA",
							family: "mpesa",
							methodType: "mobile_money",
							testnet: true,
							payer: { type: "phone", prefixes: ["254"] },
							accounts: ["174379"],
							acceptsUnsolicited: true,
							expectedWaitSeconds: { min: 1, max: 5 },
							explorerName: null,
							explorerTxTemplate: null,
							flow: "PUSH_PROMPT",
							assets: [
								{
									id: "KES",
									symbol: "KES",
									decimals: 2,
									unit: "KES",
									step: 100n,
									min: 100n,
									max: null,
								},
							],
						},
					],
					refunds: "provider",
					partialRefunds: true,
					timing: {
						checksAfterMs: [30, 30, 30],
						checkEveryMs: 30,
						hintChecksAfterMs: [30],
						unknownOutcomeFailAfterMs: 300_000,
						silentQueryAfterMs: 1_800_000,
						promptExpiresAfterMs: 300_000,
						promptWatchAfterMs: 86_400_000,
						receiptChecksAfterMs: {
							PUSH_PROMPT: [0, 30, 30],
							UNSOLICITED: [0, 30, 30],
						},
					},
				}),
				errors: {
					codes: {
						collect: new Map(),
						refund: new Map(),
						payout: new Map(),
						balance: new Map(),
					},
					fallback: "payment_initiation_failed",
				},
				check: async () => ({
					outcome: "passed",
					code: null,
					results: [],
					latestTime: null,
				}),
				collect: {
					normalizePayer: (_network, value) => value,
					prepare: () => ({
						type: "prepared",
						amount: 10_000n,
						account: "174379",
						matchKeys: ["ref"],
						nextAction: { type: "approve_on_phone" },
					}),
					send: async () => ({
						type: "started",
						providerReference: "ws_CO_resched",
					}),
					query: async () => {
						if (attemptSteps.length < 2) {
							return { status: "pending", raw: {} };
						}
						return {
							status: "succeeded",
							amount: 10_000n,
							receipt: "RCPT_ATTEMPT_FINAL",
							payer: "254712345678",
							raw: {},
						};
					},
					lookup: async () => {
						if (receiptSteps.length < 2) {
							return {
								status: "pending",
								transfers: [
									{
										type: "transfer",
										transaction: "TX_VERIFY_FINAL",
										origin: null,
										network: "mpesa",
										assetId: "KES",
										receipt: "TX_VERIFY_FINAL",
										from: "254712345678",
										to: "174379",
										amount: 15_000n,
										matchKeys: ["pi_verify_1"],
										occurredAt: settledTime,
										trust: "seen",
										facts: {},
									},
								],
							};
						}
						return {
							status: "final",
							transfers: [
								{
									type: "transfer",
									transaction: "TX_VERIFY_FINAL",
									origin: null,
									network: "mpesa",
									assetId: "KES",
									receipt: "TX_VERIFY_FINAL",
									from: "254712345678",
									to: "174379",
									amount: 15_000n,
									matchKeys: ["pi_verify_1"],
									occurredAt: settledTime,
									trust: "final",
									facts: {},
								},
							],
						};
					},
				},
				inbound: {
					routes: {},
					verify: async () => "trusted",
				},
			};

			const registry = new ProviderRegistry().register(adapter);
			const attempts = new Map<string, PaymentAttemptRecord>();
			const intents = new Map<string, StoredIntent>();
			const receipts = new Map<string, PaymentReceiptRecord>();

			const partialIntent1: Partial<StoredIntent> = {
				id: "pi_attempt_1",
				amount: 10_000,
				currency: Currency.KES,
				amount_received: 0,
				status: PaymentIntentStatus.PROCESSING,
			};
			// SAFETY: minimal intent double for neutral worker test.
			intents.set("pi_attempt_1", partialIntent1 as StoredIntent);

			const partialIntent2: Partial<StoredIntent> = {
				id: "pi_verify_1",
				amount: 15_000,
				currency: Currency.KES,
				amount_received: 0,
				status: PaymentIntentStatus.PROCESSING,
			};
			// SAFETY: minimal intent double for neutral worker test.
			intents.set("pi_verify_1", partialIntent2 as StoredIntent);

			attempts.set("pa_resched_1", {
				id: "pa_resched_1",
				payment_intent_id: "pi_attempt_1",
				provider: "DARAJA",
				network: "mpesa",
				account: "174379",
				flow: "PUSH_PROMPT",
				status: "PENDING",
				reference: "pi_attempt_1",
				provider_reference: "ws_CO_resched",
				link_reference: null,
				payer_type: "phone",
				payer_identifier: "254712345678",
				payer_hash: null,
				payer_removed_at: null,
				amount: 10_000,
				currency: "KES",
				asset_id: "KES",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: "KES",
				asset_amount: 10_000n,
				asset_offset: 0n,
				asset_amount_received: 0n,
				next_action: null,
				last_error: null,
				raw: {},
				receipt_id: null,
				hint_reference: null,
				hint_checked_at: null,
				dunning_attempt: null,
				sent_at: settledTime,
				checked_at: null,
				reconciliation_required_at: null,
				expires_at: new Date(settledTime.getTime() + 300_000),
				watch_until: new Date(settledTime.getTime() + 86_400_000),
				next_check_at: null,
				created_at: settledTime,
				updated_at: settledTime,
			});

			const partialReceipt: Partial<PaymentReceiptRecord> = {
				id: "rcpt_resched_1",
				provider: "DARAJA",
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "15000",
				provider_transaction_id: "TX_VERIFY_FINAL",
				payment_reference: "pi_verify_1",
				amount: 15_000,
				status: "DETECTED",
				payment_intent_id: null,
				matched_invoice_id: null,
				raw: { verification: { status: "pending" } },
			};
			// SAFETY: minimal receipt double for neutral worker test.
			receipts.set("rcpt_resched_1", partialReceipt as PaymentReceiptRecord);

			const partialDb: Partial<DBAdapter> = {
				transaction: async <T>(fn: (tx: DBAdapter) => Promise<T>) =>
					fn(dbAdapter),
			};
			// SAFETY: minimal transaction wrapper for neutral worker test.
			const dbAdapter = partialDb as DBAdapter;

			const findReceipt: InternalAdapter["findPaymentReceiptByProviderTransactionId"] =
				async (provider, network, txId) =>
					[...receipts.values()].find(
						(row) =>
							row.provider === provider &&
							row.network === network &&
							row.provider_transaction_id === txId,
					) ?? null;
			const partialInternal: Partial<InternalAdapter> = {
				addPaymentIntentAmountReceived: async (id, delta) => {
					const intent = intents.get(id);
					if (!intent) throw new Error("Missing payment intent");
					const amount_received = intent.amount_received + delta;
					intents.set(id, { ...intent, amount_received });
					return amount_received;
				},
				findPaymentAttempt: async (id) => attempts.get(id) ?? null,
				listPaymentAttemptsForIntent: async (intentId) =>
					[...attempts.values()].filter(
						(row) => row.payment_intent_id === intentId,
					),
				lockPaymentAttemptsForIntent: async (intentId) =>
					[...attempts.values()].filter(
						(row) => row.payment_intent_id === intentId,
					),
				lockPaymentIntent: async () => {},
				findPaymentIntentById: async (id) => intents.get(id) ?? null,
				updatePaymentAttemptStatusIfCurrent: async (id, statuses, data) => {
					const row = attempts.get(id);
					if (!row || !statuses.includes(row.status)) return null;
					const updated: PaymentAttemptRecord = { ...row, ...data };
					attempts.set(id, updated);
					return updated;
				},
				updatePaymentIntentStatusIfCurrent: async (id, statuses, data) => {
					const row = intents.get(id);
					if (!row || !statuses.includes(row.status)) return null;
					const updated: StoredIntent = { ...row, status: data.status };
					intents.set(id, updated);
					return updated;
				},
				createEvent: async () => {
					const partialEvent: Partial<
						Awaited<ReturnType<InternalAdapter["createEvent"]>>
					> = { id: "evt_resched" };
					// SAFETY: test double returns minimal event record.
					return partialEvent as Awaited<
						ReturnType<InternalAdapter["createEvent"]>
					>;
				},
				findPaymentReceiptById: async (id) => receipts.get(id) ?? null,
				findPaymentReceiptByProviderTransactionId: findReceipt,
				lockPaymentReceiptByProviderTransactionId: findReceipt,
				createPaymentReceipt: async (data) => {
					const id = `rcpt_${receipts.size + 1}`;
					const next: Partial<PaymentReceiptRecord> = {
						id,
						provider: data.provider,
						network: data.network,
						asset_id: data.asset_id,
						asset_amount: data.asset_amount,
						provider_transaction_id: data.provider_transaction_id,
						payment_reference: data.payment_reference,
						amount: data.amount,
						status: data.payment_intent_id ? "SETTLED" : "DETECTED",
						payment_intent_id: data.payment_intent_id ?? null,
						matched_invoice_id: null,
						raw: data.raw,
					};
					// SAFETY: test double creates receipt record with required fields.
					const record = next as PaymentReceiptRecord;
					receipts.set(id, record);
					return record;
				},
				updatePaymentReceipt: async (id, data) => {
					const row = receipts.get(id);
					if (!row) throw new Error(`Missing receipt ${id}`);
					const updated: PaymentReceiptRecord = {
						...row,
						raw: data.raw !== undefined ? data.raw : row.raw,
						payment_intent_id:
							data.payment_intent_id !== undefined
								? data.payment_intent_id
								: row.payment_intent_id,
						status: data.payment_intent_id ? "SETTLED" : row.status,
					};
					receipts.set(id, updated);
					return updated;
				},
			};
			// SAFETY: minimal internalAdapter implementing methods invoked by check/verify handlers.
			const internalAdapter = partialInternal as InternalAdapter;

			const partialContext: Partial<PaymentContext> = {
				adapter: dbAdapter,
				internalAdapter,
				paymentRegistry: registry,
				logger: createTestLogger(),
			};
			// SAFETY: minimal context for neutral worker test.
			const context = partialContext as PaymentContext;

			const { Worker } = bullmq();
			const worker = new Worker<PaymentJobData>(
				queues.payment.name,
				async (job, token) => {
					const deps: NeutralJobDependencies = {
						context,
						adapter: dbAdapter,
						internalAdapter,
						queues,
						apiVersion: DEFAULT_VERSION,
						job,
						token,
					};
					if (job.data.type === "attempt_check") {
						attemptSteps.push(job.data.data.attempt ?? 0);
						return handleAttemptCheck(job.data.data, deps);
					}
					if (job.data.type === "receipt_verify") {
						receiptSteps.push(job.data.data.attempt ?? 0);
						return handleReceiptVerify(job.data.data, deps);
					}
					return null;
				},
				{ connection: redis.connection, concurrency: 2 },
			);

			try {
				await worker.waitUntilReady();

				const attemptJob = await enqueueAttemptCheckJob(queues, {
					attempt_id: "pa_resched_1",
					attempt: 0,
					network: "mpesa",
				});
				const receiptJob = await enqueueReceiptVerifyJob(queues, {
					receipt_id: "rcpt_resched_1",
					attempt: 0,
					flow: "UNSOLICITED",
					network: "mpesa",
				});
				expect(attemptJob.id).toBe(attemptCheckJobId("pa_resched_1"));
				expect(receiptJob.id).toBe(receiptVerifyJobId("rcpt_resched_1"));

				await waitFor(
					() =>
						attempts.get("pa_resched_1")?.status === "SUCCEEDED" &&
						receipts.get("rcpt_resched_1")?.status === "SETTLED",
				);

				expect(attemptSteps).toEqual([0, 1]);
				expect(intents.get("pi_attempt_1")?.status).toBe(
					PaymentIntentStatus.SUCCEEDED,
				);
				expect(receiptSteps).toEqual([0, 1]);
				expect(intents.get("pi_verify_1")?.status).toBe(
					PaymentIntentStatus.SUCCEEDED,
				);
			} finally {
				await worker.close();
			}
		}, 30_000);
	},
);
