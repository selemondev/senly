import { ApiError } from "@senly/errors";
import { ProviderEventRecordStatus } from "@senly/machines/provider_event_record/provider_event_record.machine";
import {
	Currency,
	PaymentIntentStatus,
	PaymentProviders,
	RefundStatus,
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

import { creditBalance, debitBalance } from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { initiateProviderPayment } from "@/core/payments/initiate-provider-payment";
import { ingestProviderCallback } from "@/core/payments/provider-callback";
import type { PaymentProvider } from "@/core/payments/provider-registry";
import {
	ProviderCapability,
	ProviderRegistry,
} from "@/core/payments/provider-registry";
import { returnRefundBalance } from "@/core/payments/refund-balance";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handlePaymentCallbackDurable,
	handlePaymentStatusPoll,
	handleRefundInitiation,
	handleRefundResult,
} from "@/core/queue/workers/worker";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();

const SIGNATURE = "fakepay-secret";

describe.skipIf(skip !== null)(
	"a second payment provider registered by a plugin (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;
		let initiated: string[];
		let refundsSent: Array<{ providerTransactionId: string; amount: number }>;

		const fakePay: PaymentProvider = {
			id: "FAKEPAY",
			displayName: "FakePay",
			accountId: "fakepay-1",
			clearingAccount: "FAKEPAY_CLEARING",
			amounts: {
				unit: 1,
				assertChargeable: () => {},
				assertRefundable: () => {},
			},
			capabilities: () => [
				ProviderCapability.INITIATE_PUSH,
				ProviderCapability.QUERY_STATUS,
				ProviderCapability.REFUND,
			],
			supports: () => true,
			initiate: async (_context, intent) => {
				initiated.push(intent.id);
			},
			queryStatus: async ({ providerTransactionId }) => ({
				status: TransactionStatus.COMPLETED,
				providerReference: providerTransactionId,
				amount: null,
				raw: {},
			}),
			verifyCallback: async (_context, request) => {
				if (request.headers.get("x-fakepay-signature") !== SIGNATURE) {
					throw new ApiError("Bad signature", "FAKEPAY_SIGNATURE_INVALID", 403);
				}
				return undefined;
			},
			parseCallback: ({ body }) => {
				if (!body || typeof body !== "object" || !("reference" in body)) {
					return null;
				}
				const { reference, amount, ok, receipt } = body as {
					reference: string;
					amount: number;
					ok: boolean;
					receipt?: string;
				};
				return {
					providerTransactionId: reference,
					paymentIntentId: null,
					providerEventId: `fakepay-${reference}`,
					providerReceiptNumber: receipt ?? null,
					resultCode: ok ? 0 : 1,
					resultDescription: ok ? "Paid" : "Declined",
					amount,
					raw: { reference, amount, ok },
				};
			},
			refund: async (request) => {
				refundsSent.push(request);
				return {
					accepted: true,
					originatorConversationId: `fp-refund-${request.providerTransactionId}`,
					conversationId: null,
					raw: {},
				};
			},
		};

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-second-provider-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = {
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				paymentRegistry: new ProviderRegistry().register(fakePay),
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await queues.payment.obliterate({ force: true });
			initiated = [];
			refundsSent = [];
		});

		let seq = 0;
		const seedProcessingIntent = async (
			amount: number,
			reference: string,
			options?: { receivedPayment?: boolean },
		) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `second-provider-${Date.now()}-${seq}@example.com`,
				first_name: "Amina",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const intent = await kit.internalAdapter.createPaymentIntent(
				{
					amount,
					currency: Currency.KES,
					phone_number: customer.phone_number ?? "+254700000000",
					customer_id: customer.id,
					provider: "FAKEPAY",
				},
				options,
			);
			await initiateProviderPayment(context.paymentRegistry, queues, intent);
			const processing =
				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.REQUIRES_CONFIRMATION],
					{
						status: PaymentIntentStatus.PROCESSING,
						provider_transaction_id: reference,
					},
				);
			return { intent: processing!, customer };
		};

		const callbackRequest = (body: unknown, signature = SIGNATURE) => ({
			body,
			headers: new Headers({ "x-fakepay-signature": signature }),
			url: "https://merchant.example.com/fakepay/callback",
			sourceIp: "203.0.113.9",
		});

		const queuedCallbacks = async () =>
			(
				await queues.payment.getJobs(["waiting", "prioritized", "delayed"])
			).filter((job) => job.data.type === "callback");

		const runCallbacks = async () => {
			for (const job of await queuedCallbacks()) {
				await handlePaymentCallbackDurable(
					job.data.data,
					context,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
				);
				await job.remove();
			}
		};

		const ledgerFor = async (sourceType: string, sourceId: string) => {
			const { rows } = await kit.pool.query<{
				account: string;
				direction: string;
				amount: string;
			}>(
				"select account, direction, amount::text from ledger_entries where source_type = $1 and source_id = $2 order by account, direction",
				[sourceType, stripPrefix(sourceId)],
			);
			return rows.map((row) => ({ ...row, amount: Number(row.amount) }));
		};

		const assertBalanced = (
			legs: Array<{ direction: string; amount: number }>,
		) => {
			const sum = (direction: string) =>
				legs
					.filter((leg) => leg.direction === direction)
					.reduce((total, leg) => total + leg.amount, 0);
			expect(sum("DEBIT")).toBe(sum("CREDIT"));
			expect(sum("DEBIT")).toBeGreaterThan(0);
		};

		test("takes a payment from initiation through callback to succeeded and posts to its own clearing account", async () => {
			const { intent } = await seedProcessingIntent(150_000, "FP_CB_1");
			expect(initiated).toEqual([intent.id]);

			await expect(
				ingestProviderCallback(
					context,
					"FAKEPAY",
					callbackRequest(
						{ reference: "FP_CB_1", amount: 150_000, ok: true },
						"wrong",
					),
				),
			).rejects.toMatchObject({ errorCode: "FAKEPAY_SIGNATURE_INVALID" });
			expect(await queuedCallbacks()).toHaveLength(0);

			const intake = await ingestProviderCallback(
				context,
				"FAKEPAY",
				callbackRequest({ reference: "FP_CB_1", amount: 150_000, ok: true }),
			);
			expect(intake).toMatchObject({ matched: true });
			const [job] = await queuedCallbacks();
			expect(job!.data.data.provider_account_id).toBe("fakepay-1");
			await runCallbacks();

			const settled = await kit.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			expect(settled?.status).toBe(PaymentIntentStatus.SUCCEEDED);
			const legs = await ledgerFor("payment_intent", intent.id);
			assertBalanced(legs);
			expect(legs).toContainEqual({
				account: "FAKEPAY_CLEARING",
				direction: "DEBIT",
				amount: 150_000,
			});
			expect(legs.some((leg) => leg.account === "MPESA_CLEARING")).toBe(false);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("ignores the provider receipt number when settling a callback: no Daraja receipt lock and no Daraja status query", async () => {
			const { intent: holder } = await seedProcessingIntent(
				150_000,
				"FP_HOLDER",
			);
			await kit.internalAdapter.createPaymentReceipt({
				provider: PaymentProviders.DARAJA,
				provider_transaction_id: "SHARED_RECEIPT",
				payment_reference: "other",
				amount: 150_000,
				provider_transaction_time: "20260101000000",
				provider_recorded_at: Math.floor(Date.now() / 1000),
				receiver_account_id: "174379",
				payer_phone_number: "254700000000",
				payer_phone_number_is_masked: false,
				payment_intent_id: holder.id,
				raw_payload: {},
			});
			const { intent } = await seedProcessingIntent(150_000, "FP_RECEIPT");
			const statusQueries: unknown[] = [];
			const verifier = {
				queues,
				breakers: {} as never,
				darajaClientFor: () =>
					({
						transactionStatusQuery: async (request: unknown) => {
							statusQueries.push(request);
						},
					}) as never,
			};
			const withRedis = {
				...context,
				options: {
					...context.options,
					redis: { get: async () => null, set: async () => "OK" },
				},
			} as unknown as PaymentContext;

			await ingestProviderCallback(
				context,
				"FAKEPAY",
				callbackRequest({
					reference: "FP_RECEIPT",
					amount: 150_000,
					ok: true,
					receipt: "SHARED_RECEIPT",
				}),
			);
			for (const job of await queuedCallbacks()) {
				await handlePaymentCallbackDurable(
					job.data.data,
					withRedis,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
					verifier,
				);
				await job.remove();
			}

			const settled = await kit.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			expect(settled?.status).toBe(PaymentIntentStatus.SUCCEEDED);
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from provider_event_records where payment_intent_id = $1",
				[stripPrefix(intent.id)],
			);
			expect(rows.map((row) => row.status)).not.toContain(
				ProviderEventRecordStatus.IGNORED,
			);
			const verificationJobs = (
				await queues.payment.getJobs([
					"waiting",
					"prioritized",
					"delayed",
					"active",
				])
			).filter((job) => job.data.type === "stk_receipt_verification");
			expect(verificationJobs).toHaveLength(0);
			expect(statusQueries).toEqual([]);
			const { rows: receipts } = await kit.pool.query<{
				payment_intent_id: string | null;
			}>(
				"select payment_intent_id from payment_receipts where provider_transaction_id = 'SHARED_RECEIPT'",
			);
			expect(receipts.map((row) => row.payment_intent_id)).toEqual([
				stripPrefix(holder.id),
			]);
		});

		test("recovers a payment whose callback never arrived through the status sweep", async () => {
			const { intent } = await seedProcessingIntent(150_050, "FP_SWEEP");

			const result = await handlePaymentStatusPoll(
				kit.internalAdapter,
				queues,
				{
					paymentRegistry: context.paymentRegistry,
					staleBefore: new Date(Date.now() + 60_000),
					limit: 10,
					onError: (_id, error) => {
						throw error;
					},
				},
			);
			expect(result).toMatchObject({ polled: 1, errored: 0 });
			const [job] = await queuedCallbacks();
			expect(job!.data.data).toMatchObject({
				provider: "FAKEPAY",
				provider_account_id: "fakepay-1",
				amount: 150_050,
			});
			await runCallbacks();

			const settled = await kit.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			expect(settled?.status).toBe(PaymentIntentStatus.SUCCEEDED);
			const legs = await ledgerFor("payment_intent", intent.id);
			assertBalanced(legs);
			expect(legs).toContainEqual({
				account: "FAKEPAY_CLEARING",
				direction: "DEBIT",
				amount: 150_050,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("refunds a succeeded payment through the provider and posts the refund balanced", async () => {
			const { intent, customer } = await seedProcessingIntent(
				150_000,
				"FP_RF_1",
			);
			await ingestProviderCallback(
				context,
				"FAKEPAY",
				callbackRequest({ reference: "FP_RF_1", amount: 150_000, ok: true }),
			);
			await runCallbacks();

			const refund = await kit.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customer.id,
				amount: 150_000,
				currency: Currency.KES,
				provider: "FAKEPAY",
			});
			await kit.pool.query(
				"update refunds set status = 'PROCESSING' where id = $1",
				[stripPrefix(refund.id)],
			);

			await handleRefundInitiation(
				{
					refund_id: refund.id,
					provider: "FAKEPAY",
					provider_account_id: "fakepay-1",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION as never,
				{
					darajaFn: { fire: async (fn: () => Promise<unknown>) => fn() },
				} as never,
				{} as never,
			);
			const afterInitiation = await kit.internalAdapter.findRefundById(
				refund.id,
			);
			expect(
				refundsSent,
				JSON.stringify({
					status: afterInitiation?.status,
					error: afterInitiation?.last_error,
					metadata: afterInitiation?.provider_metadata,
				}),
			).toEqual([
				{
					providerTransactionId: "FP_RF_1",
					amount: 150_000,
					remarks: undefined,
				},
			]);

			await handleRefundResult(
				{
					refund_id: refund.id,
					provider: "FAKEPAY",
					provider_account_id: "fakepay-1",
					provider_event_id: "fakepay-refund-1",
					provider_event_payload_hash: "hash-fakepay-refund-1",
					result_code: 0,
					result_description: "Refunded",
					provider_transaction_id: "FP_REFUND_1",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION as never,
			);

			const settled = await kit.internalAdapter.findRefundById(refund.id);
			expect(settled?.status).toBe(RefundStatus.SUCCEEDED);
			const legs = await ledgerFor("refund", refund.id);
			assertBalanced(legs);
			expect(legs).toContainEqual({
				account: "FAKEPAY_CLEARING",
				direction: "CREDIT",
				amount: 150_000,
			});
			const { rows } = await kit.pool.query<{ debit: string; credit: string }>(
				`select coalesce(sum(amount) filter (where direction = 'DEBIT'), 0)::text as debit,
				        coalesce(sum(amount) filter (where direction = 'CREDIT'), 0)::text as credit
				   from ledger_entries`,
			);
			expect(rows[0]!.debit).toBe(rows[0]!.credit);
			const { rows: clearing } = await kit.pool.query<{ balance: string }>(
				`select coalesce(sum(case when direction = 'DEBIT' then amount else -amount end), 0)::text as balance
				   from ledger_entries where account = 'FAKEPAY_CLEARING'`,
			);
			expect(clearing[0]!.balance).toBe("0");
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("reclaims a returned balance refund into the provider's own clearing account", async () => {
			const { intent, customer } = await seedProcessingIntent(
				150_000,
				"FP_RECLAIM",
			);
			await ingestProviderCallback(
				context,
				"FAKEPAY",
				callbackRequest({
					reference: "FP_RECLAIM",
					amount: 150_000,
					ok: true,
				}),
			);
			await runCallbacks();
			const writer = { apiVersion: DEFAULT_VERSION };
			await creditBalance(
				kit.internalAdapter,
				kit.adapter,
				{ customerId: customer.id, type: "ADJUSTMENT", amount: 150_000 },
				writer,
			);
			const refund = await kit.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customer.id,
				amount: 150_000,
				currency: Currency.KES,
				provider: "FAKEPAY",
				from_balance: true,
			});
			await debitBalance(
				kit.internalAdapter,
				kit.adapter,
				{
					customerId: customer.id,
					type: "REFUND",
					amount: 150_000,
					refundId: refund.id,
					paymentIntentId: intent.id,
				},
				writer,
			);
			await kit.pool.query(
				"update refunds set status = 'CANCELED', canceled_at = now() where id = $1",
				[stripPrefix(refund.id)],
			);
			await returnRefundBalance(
				kit.internalAdapter,
				kit.adapter,
				refund,
				writer,
			);

			await handleRefundResult(
				{
					refund_id: refund.id,
					provider: "FAKEPAY",
					provider_account_id: "fakepay-1",
					provider_event_id: "fakepay-refund-late",
					provider_event_payload_hash: "hash-fakepay-refund-late",
					result_code: 0,
					result_description: "Refunded",
					provider_transaction_id: "FP_REFUND_LATE",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION as never,
			);

			const { rows: reclaims } = await kit.pool.query<{ id: string }>(
				"select id from customer_balance_transactions where type = 'REFUND_RECLAIMED' and refund_id = $1",
				[stripPrefix(refund.id)],
			);
			expect(reclaims).toHaveLength(1);
			const legs = await ledgerFor(
				"customer_balance_transaction",
				reclaims[0]!.id,
			);
			expect(legs).toEqual([
				{ account: "CUSTOMER_BALANCE", direction: "DEBIT", amount: 150_000 },
				{ account: "FAKEPAY_CLEARING", direction: "CREDIT", amount: 150_000 },
			]);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});
	},
);
