import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	RefundStatus,
} from "@senly/shared";
import { Redis } from "ioredis";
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

import { recoverPulledC2BTransaction } from "@/core/api/routes/providers/daraja-c2b";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	stkAccountReference,
	resolveReversalTransactionId,
	stkReceiptNumber,
} from "@/core/payments/stk-receipt";
import type { ReversalRequest } from "@/core/providers/daraja/types";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handlePaymentCallbackDurable,
	handlePaymentStatusCheck,
} from "@/core/queue/workers/payments";
import { handleRefundInitiation } from "@/core/queue/workers/refunds";
import { createRuntimeEvents } from "@/core/runtime/events";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type {
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type {
	InternalQueues,
	PaymentCallbackJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createPassThroughBreakers,
	stubDarajaReversal,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const paymentRegistry = createTestPaymentRegistry();

const skip = integrationUnavailableReason();

const breakers = createPassThroughBreakers();

const OTHER_PAYER = "254799999990";

describe.skipIf(skip !== null)(
	"STK receipt claims check the payer phone (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			raw = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await raw.connect();
			stubDarajaCollectEnv();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-stk-claim-phone-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			// SAFETY: ioredis Redis implements the runtime client contract expected by ioRedisAdapter.
			const redisClient = raw as never;
			context = partialFake<PaymentRequestContext>({
				options: {
					version: DEFAULT_VERSION,
					redis: ioRedisAdapter({
						client: redisClient,
						keyPrefix: `stk-claim-phone-${Date.now()}:`,
					}),
				},
				secret: "stk-claim-phone-instance-secret-0123456789",
				dunning: DEFAULT_DUNNING_CONFIG,
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				runtimeEvents: createRuntimeEvents(),
				plugins: [],
				pluginEvents: {},
				requestId: "req_stk_claim_phone",
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
					set: () => {},
					logWarning: () => {},
					flush: async () => {},
				},
				paymentRegistry,
			});
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			raw?.disconnect();
			await redis?.teardown();
			await kit?.teardown();
		}, 120_000);

		beforeEach(async () => {
			await kit.reset();
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		let seq = 0;
		const seedPaidStkPayment = async (amount: number) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `stk-claim-phone-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			const invoiceId = stripPrefix(invoice.id);
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
				       finalized_at = now(), updated_at = now(),
				       number = 'INV-' || upper(right(replace(id::text, '-', ''), 12))
				 where id = $2`,
				[amount, invoiceId],
			);
			const created = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: customer.phone_number!,
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoiceId,
			});
			const id = stripPrefix(created.id);
			const checkoutRequestId = `ws_CO_${id}`;
			await kit.pool.query(
				"update payment_intents set status = 'PROCESSING' where id = $1",
				[id],
			);
			await kit.internalAdapter.updatePaymentIntent(id, {
				provider_transaction_id: checkoutRequestId,
				provider_metadata: {
					merchant_request_id: `mr_${checkoutRequestId}`,
					checkout_request_id: checkoutRequestId,
				},
			});
			const round =
				(await kit.internalAdapter.findPaymentIntentLatestAttemptId(id))!;
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[invoiceId, id],
			);

			const stkQuery = async () => ({
				ResponseCode: "0",
				ResponseDescription: "accepted",
				MerchantRequestID: `mr_${checkoutRequestId}`,
				CheckoutRequestID: checkoutRequestId,
				ResultCode: "0",
				ResultDesc: "The service request is processed successfully.",
			});
			await handlePaymentStatusCheck(
				{
					payment_intent_id: id,
					provider: "DARAJA",
					provider_account_id: "600000",
					provider_transaction_id: checkoutRequestId,
					initiation_attempt: round,
					attempt: 1,
					max_attempts: 3,
				},
				context,
				kit.internalAdapter,
				queues,
				breakers,
				testDarajaAdapterFor({ stkQuery }),
			);
			for (const job of await queues.payment.getJobs([
				"waiting",
				"delayed",
				"prioritized",
			])) {
				if (job?.data.type !== "callback") continue;
				await job.remove();
				// SAFETY: the guard above verified job.data.type === "callback".
				const callbackData = job.data.data as PaymentCallbackJobData;
				await handlePaymentCallbackDurable(
					callbackData,
					context,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
					{
						queues,
						breakers,
						darajaAdapterFor: testDarajaAdapterFor({ stkQuery }),
					},
				);
			}

			const intent = await kit.internalAdapter.findPaymentIntentById(id);
			const attempt = (
				await kit.internalAdapter.findLatestPaymentAttempts([id])
			).get(addPrefix("payment_intents", id));
			expect(intent?.status).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(stkReceiptNumber(attempt!)).toBeNull();
			return {
				intent: intent!,
				customerId: customer.id,
				ownMsisdn: customer.phone_number!.replace("+", ""),
			};
		};

		const recordPulled = (args: {
			transId: string;
			billRef: string;
			amountMinor: number;
			msisdn: string;
		}) =>
			recoverPulledC2BTransaction(
				partialFake<Parameters<typeof recoverPulledC2BTransaction>[0]>({
					context,
				}),
				{
					transaction_id: args.transId,
					trx_date: "",
					transaction_at: Date.now(),
					msisdn: args.msisdn,
					transaction_type: "Pay Bill Online",
					bill_ref_number: args.billRef,
					amount: args.amountMinor,
				},
			);

		const receiptHolder = async (transId: string) => {
			const { rows } = await kit.pool.query<{
				payment_intent_id: string | null;
			}>(
				"select payment_intent_id from payment_receipts where provider_transaction_id = $1",
				[transId],
			);
			return rows[0]?.payment_intent_id;
		};

		const storedReceiptNumber = async (intentId: string) =>
			stkReceiptNumber(
				(await kit.internalAdapter.findLatestPaymentAttempts([intentId])).get(
					addPrefix("payment_intents", intentId),
				)!,
			);

		const refundAndCaptureReversals = async (
			intentId: string,
			customerId: string,
			amount: number,
		) => {
			const refund = await kit.internalAdapter.createRefund({
				payment_intent_id: intentId,
				customer_id: customerId,
				amount,
				currency: Currency.KES,
				provider: "DARAJA",
			});
			await kit.internalAdapter.updateRefundStatusIfCurrent(
				refund.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING },
			);
			const reverse = vi.fn(async (input: ReversalRequest) => ({
				OriginatorConversationID: `oc_${input.transaction_id}`,
				ConversationID: "c_1",
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
			}));
			stubDarajaReversal(paymentRegistry, reverse);
			await handleRefundInitiation(
				{
					refund_id: refund.id,
					provider: "DARAJA",
					provider_account_id: "600000",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
				breakers,
				testDarajaAdapterFor({}),
			);
			return reverse.mock.calls.map(([input]) => input.transaction_id);
		};

		test("a receipt from another payer phone carrying an STK payment's AccountReference and amount is not claimed as that payment's receipt", async () => {
			const { intent } = await seedPaidStkPayment(2_600);
			const intentId = stripPrefix(intent.id);

			await recordPulled({
				transId: "QKOTHERPHN",
				billRef: stkAccountReference(intent),
				amountMinor: 2_600,
				msisdn: OTHER_PAYER,
			});

			expect({
				holder: await receiptHolder("QKOTHERPHN"),
				receiptNumber: await storedReceiptNumber(intentId),
			}).toEqual({ holder: null, receiptNumber: null });
		});

		test("a refund of that STK payment reverses the customer's own receipt, never the other payer's", async () => {
			const { intent, customerId, ownMsisdn } = await seedPaidStkPayment(2_600);
			const intentId = stripPrefix(intent.id);
			const billRef = stkAccountReference(intent);

			await recordPulled({
				transId: "QKOTHERPHN",
				billRef,
				amountMinor: 2_600,
				msisdn: OTHER_PAYER,
			});
			await recordPulled({
				transId: "QKOWNPHONE",
				billRef,
				amountMinor: 2_600,
				msisdn: ownMsisdn,
			});

			const reversed = await refundAndCaptureReversals(
				intentId,
				customerId,
				2_600,
			);

			expect({
				reversed,
				receiptNumber: await storedReceiptNumber(intentId),
			}).toEqual({ reversed: ["QKOWNPHONE"], receiptNumber: "QKOWNPHONE" });
		});

		test("a receipt whose payer phone is masked and unconfirmed is not claimed as the STK payment's receipt", async () => {
			const { intent } = await seedPaidStkPayment(2_600);
			const intentId = stripPrefix(intent.id);

			await recordPulled({
				transId: "QKMASKED01",
				billRef: stkAccountReference(intent),
				amountMinor: 2_600,
				msisdn: "2547 ***** 126",
			});

			expect({
				holder: await receiptHolder("QKMASKED01"),
				receiptNumber: await storedReceiptNumber(intentId),
			}).toEqual({ holder: null, receiptNumber: null });
		});

		test("a masked receipt whose full payer number was confirmed is claimed by the STK payment with that phone", async () => {
			const { intent, ownMsisdn } = await seedPaidStkPayment(2_600);
			const intentId = stripPrefix(intent.id);
			await kit.internalAdapter.createPaymentReceipt({
				provider: "DARAJA",
				provider_transaction_id: "QKMASKED02",
				payment_reference: stkAccountReference(intent),
				amount: 2_600,
				currency: Currency.KES,
				provider_transaction_time: "",
				occurred_at: Math.floor(Date.now() / 1000),
				account: "600000",
				payer_phone_number: "2547 ***** 126",
				normalized_payer_phone_number: ownMsisdn,
				payer_is_masked: true,
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "2600",
			});

			const resolved = await resolveReversalTransactionId(
				context,
				kit.adapter,
				intent,
				{ apiVersion: DEFAULT_VERSION },
			);

			expect({
				resolved,
				holder: await receiptHolder("QKMASKED02"),
				receiptNumber: await storedReceiptNumber(intentId),
			}).toEqual({
				resolved: "QKMASKED02",
				holder: intentId,
				receiptNumber: "QKMASKED02",
			});
		});
	},
);
