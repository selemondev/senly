import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { transitionPaymentIntent } from "@senly/machines/payment_intent/payment_intent.transition.machine";
import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
	RefundReason,
	RefundStatus,
	SubscriptionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { payInvoice } from "@/core/api/routes/invoices/index";
import { confirmPaymentIntent } from "@/core/api/routes/payment-intents/index";
import { creditableOnPayment } from "@/core/credit-notes/credit-notes";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { violatesConstraint } from "@/core/idempotency";
import type { PaymentProviderAdapter } from "@/core/payments/contract";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { loadBullmq } from "@/core/queue/bullmq";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handleInvoiceAutoCharge,
	runInvoiceDunningAction,
} from "@/core/queue/workers/invoices";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import { handleSubscriptionDunning } from "@/core/queue/workers/subscriptions";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import { findSentPromptTimes } from "@/core/subscriptions/dunning";
import {
	classifyRetryCode,
	planNextRetry,
	resolveDunningConfig,
} from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	InvoiceJobData,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();
const AMOUNT = 150_000;
const PHONE = "+254708374149";

const passthrough = createPaymentMiddleware(async () => ({}));
// SAFETY: confirmPaymentIntent only reads the four rate-limiter middleware slots.
const rateLimiters: RateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as never;

interface MockQueryOutcome {
	status: "succeeded";
	receiptCode: string;
	amountBaseUnits: bigint;
	payer?: string;
}

const makeMockAdapter = (
	refunds: "provider" | "recorded",
	queryResult: () => Promise<MockQueryOutcome>,
): PaymentProviderAdapter => {
	const isProvider = refunds === "provider";
	const networkId = "mpesa";
	const adapter: PaymentProviderAdapter = {
		id: "DARAJA",
		describe: () => ({
			networks: [
				{
					id: networkId,
					slug: networkId,
					name: isProvider ? "M-PESA" : "Recorded Push",
					family: "mpesa",
					methodType: "mobile_money",
					testnet: true,
					payer: { type: "phone", prefixes: ["254"] },
					accounts: ["600000"],
					acceptsUnsolicited: true,
					expectedWaitSeconds: { min: 10, max: 60 },
					explorerName: null,
					explorerTxTemplate: null,
					flow: "PUSH_PROMPT",
					assets: [
						{
							id: Currency.KES,
							symbol: Currency.KES,
							decimals: 2,
							unit: Currency.KES,
							min: 100n,
							max: 25_000_000n,
							step: 100n,
						},
					],
				},
			],
			refunds,
			partialRefunds: true,
			timing: {
				checksAfterMs: [30_000, 60_000, 120_000],
				checkEveryMs: 3_600_000,
				hintChecksAfterMs: [30_000, 120_000],
				unknownOutcomeFailAfterMs: 300_000,
				silentQueryAfterMs: 1_800_000,
				promptExpiresAfterMs: 300_000,
				promptWatchAfterMs: 86_400_000,
				receiptChecksAfterMs: {
					PUSH_PROMPT: [0, 300_000],
					UNSOLICITED: [0, 30_000],
				},
			},
		}),
		errors: {
			codes: {
				collect: new Map<string, string>(),
				refund: new Map<string, string>(),
				payout: new Map<string, string>(),
				balance: new Map<string, string>(),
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
			prepare: ({ expectedAmount }) => ({
				kind: "prepared",
				amount: expectedAmount,
				account: "600000",
				matchKeys: [],
				nextAction: { type: "approve_on_phone" },
			}),
			send: async () => ({
				kind: "started",
				providerReference: `ref_${randomUUID().slice(0, 8)}`,
			}),
			query: async () => {
				const res = await queryResult();
				return {
					status: "succeeded",
					receipt: res.receiptCode,
					amount: res.amountBaseUnits,
					payer: res.payer ?? null,
					raw: {},
				};
			},
			lookup: async () => ({ status: "not_found" }),
		},
		inbound: {
			routes: {},
			verify: async () => "trusted",
		},
	};
	if (isProvider) {
		return {
			...adapter,
			refund: {
				start: async () => ({
					kind: "started" as const,
					providerRefundReference: `rev_${randomUUID().slice(0, 8)}`,
				}),
				query: async () => ({ status: "pending" as const, raw: {} }),
			},
		};
	}
	return adapter;
};

describe.skipIf(skip !== null)(
	"issue #1583 acceptance criteria: failed attempts stay on same intent, dunning retries add attempts, late duplicates create balance-funding intents",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			await loadBullmq();
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				email: true,
				connection: redis.connection,
				prefix: `ac1583-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		const buildContext = (paymentRegistry: ProviderRegistry): PaymentContext =>
			// SAFETY: the routes and workers under test read only these context fields.
			({
				options: {
					version: DEFAULT_VERSION,
					billingTimeZone: "Africa/Nairobi",
					redis: {
						consumeAll: async (buckets: unknown[]) =>
							buckets.map(() => ({
								admitted: true,
								count: 0,
								remaining: 1,
								reset: Date.now(),
							})),
					},
				},
				dunning: resolveDunningConfig({
					retryHours: { start: 0, end: 24 },
					spreadMinutes: 0,
					invoiceReminders: {
						offsetsDays: [-3, 0, 3],
						uncollectibleAfterDays: 7,
					},
				}),
				secret: "ac1583-test-secret-0123456789abcdef",
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				paymentRegistry,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				requestId: "req_ac1583",
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
					logWarning: () => {},
				},
			}) as never;

		beforeEach(async () => {
			await kit.reset();
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
			context = buildContext(createTestPaymentRegistry());
		});

		const callConfirmRoute = (
			input: DirectEndpointInput,
			ctx: PaymentContext = context,
		) =>
			// SAFETY: confirmPaymentIntent returns a callable better-call endpoint.
			(confirmPaymentIntent(rateLimiters) as DirectEndpoint)({
				context: ctx,
				...input,
			});

		const callPayInvoiceRoute = (
			input: DirectEndpointInput,
			ctx: PaymentContext = context,
		) =>
			// SAFETY: payInvoice returns a callable better-call endpoint.
			(payInvoice(rateLimiters) as DirectEndpoint)({
				context: ctx,
				...input,
			});

		const seedCustomer = async (withPhoneMethod = true) => {
			seq += 1;
			const customerInput: Parameters<
				typeof kit.internalAdapter.createCustomer
			>[0] = {
				email: `ac1583-${Date.now()}-${seq}@example.com`,
				first_name: "Amina",
			};
			if (withPhoneMethod) {
				customerInput.phone_number = PHONE;
			}
			const customer = await kit.internalAdapter.createCustomer(customerInput);
			if (withPhoneMethod) {
				await kit.internalAdapter.createPaymentMethod({
					customer_id: customer.id,
					payer: { type: "phone", value: PHONE },
					provider: "DARAJA",
				});
			}
			return customer;
		};

		const seedOpenSubscriptionInvoice = async (withPhoneMethod = true) => {
			const customer = await seedCustomer(withPhoneMethod);
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Pro plan ${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: AMOUNT,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			const subscriptionId = stripPrefix(subscription.id);
			await kit.pool.query(
				`update subscriptions
				   set status = 'ACTIVE', collection_method = 'SEND_INVOICE', days_until_due = null
				 where id = $1`,
				[subscriptionId],
			);
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from invoices where subscription_id = $1",
				[subscriptionId],
			);
			const invoiceId = rows[0]!.id;
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', collection_method = 'SEND_INVOICE', due_date = null,
				       subtotal = $2, total = $2, amount_due = $2,
				       finalized_at = now(), updated_at = now(),
				       number = 'INV-AC-' || right(replace(id::text, '-', ''), 12)
				 where id = $1`,
				[invoiceId, AMOUNT],
			);
			return { customer, subscriptionId, invoiceId };
		};

		const failLatestStkAttempt = async (intentId: string) => {
			const attempts =
				await kit.internalAdapter.listPaymentAttemptsForIntent(intentId);
			const latest = attempts.at(-1)!;
			const key = stripPrefix(latest.id);
			const checkoutRequestId = latest.provider_reference ?? `ws_CO_${key}`;
			if (!latest.provider_reference) {
				await kit.internalAdapter.updatePaymentAttemptStatusIfCurrent(
					latest.id,
					[latest.status],
					{
						status: "PENDING",
						provider_reference: checkoutRequestId,
						sent_at: new Date(),
					},
				);
			}
			await handlePaymentCallbackDurable(
				{
					provider: "DARAJA",
					provider_account_id: "600000",
					payment_intent_id: intentId,
					provider_transaction_id: checkoutRequestId,
					provider_event_id: `EVT_${key}`,
					provider_event_payload_hash: `hash_${key}`,
					result_code: 1032,
					result_description: "Request cancelled by user",
					amount: AMOUNT,
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);
		};

		test("AC1: KES 1,500 prompt failing leaves intent REQUIRES_CONFIRMATION and second confirm creates attempt 2 on the same intent", async () => {
			const customer = await seedCustomer();
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: AMOUNT,
				currency: Currency.KES,
				phone_number: PHONE,
				customer_id: customer.id,
				provider: "DARAJA",
			});

			await callConfirmRoute({
				method: "POST",
				params: { id: intent.id },
				body: {},
				query: {},
				headers: { "idempotency-key": randomUUID() },
			});
			await failLatestStkAttempt(intent.id);

			const afterFirstFail = await kit.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			expect(afterFirstFail?.status).toBe(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);
			expect(afterFirstFail?.latest_attempt?.status).toBe("FAILED");

			await callConfirmRoute({
				method: "POST",
				params: { id: intent.id },
				body: {},
				query: {},
				headers: { "idempotency-key": randomUUID() },
			});

			const afterSecondConfirm =
				await kit.internalAdapter.findPaymentIntentById(intent.id);
			const attempts = await kit.internalAdapter.listPaymentAttemptsForIntent(
				intent.id,
			);
			expect(afterSecondConfirm?.id).toBe(intent.id);
			expect(afterSecondConfirm?.status).toBe(PaymentIntentStatus.PROCESSING);
			expect(attempts).toHaveLength(2);
			expect(attempts.map((attempt) => attempt.status)).toEqual([
				"FAILED",
				"STARTED",
			]);
			expect(afterSecondConfirm?.latest_attempt?.id).toBe(attempts[1]?.id);
		});

		test("only explicit invoice payments create attempts and count toward the daily prompt cap", async () => {
			const { subscriptionId, invoiceId } = await seedOpenSubscriptionInvoice();

			const runAutoCharge = async (jobId: string) => {
				await handleInvoiceAutoCharge(
					context,
					// SAFETY: auto-charge handler reads only job.id and job.data.
					{
						id: jobId,
						data: {
							type: "auto_charge",
							data: { invoice_id: invoiceId },
						},
					} as Job<InvoiceJobData>,
					kit.internalAdapter,
					queues,
					kit.adapter,
				);
			};

			await runAutoCharge(`ac-${invoiceId}-1`);
			expect(
				await kit.internalAdapter.findPaymentIntentsByInvoice(invoiceId),
			).toEqual([]);
			const pay = () =>
				callPayInvoiceRoute({
					method: "POST",
					params: { id: addPrefix("invoices", invoiceId) },
					body: {},
					headers: { "idempotency-key": randomUUID() },
				});
			await pay();
			const firstLinked = (
				await kit.internalAdapter.findPaymentIntentsByInvoice(invoiceId)
			)[0]!;
			await failLatestStkAttempt(firstLinked.id);

			for (const attempt of [2, 3]) {
				await queues.invoice.obliterate({ force: true });
				await handleSubscriptionDunning(
					context,
					// SAFETY: dunning handler reads only job.id and job.data.
					{
						id: `dunning-${invoiceId}-${attempt}`,
						data: {
							type: "dunning",
							data: {
								subscription_id: subscriptionId,
								invoice_id: invoiceId,
								attempt,
								max_attempts: 4,
							},
						},
					} as Job<SubscriptionJobData>,
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);
				const queued = (
					await queues.invoice.getJobs(["waiting", "delayed"])
				).filter((job) => job.data.type === "auto_charge");
				expect(queued).toEqual([]);
				await pay();
				await failLatestStkAttempt(firstLinked.id);
			}

			const intents =
				await kit.internalAdapter.findPaymentIntentsByInvoice(invoiceId);
			expect(intents).toHaveLength(1);
			expect(intents[0]?.status).toBe(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);
			const attempts = await kit.internalAdapter.listPaymentAttemptsForIntent(
				intents[0]!.id,
			);
			expect(attempts).toHaveLength(3);
			expect(attempts.map((row) => row.flow)).toEqual([
				"PUSH_PROMPT",
				"PUSH_PROMPT",
				"PUSH_PROMPT",
			]);
			expect(attempts.map((row) => row.status)).toEqual([
				"FAILED",
				"FAILED",
				"FAILED",
			]);
			expect(attempts.map((row) => row.dunning_attempt)).toEqual([
				null,
				null,
				null,
			]);

			const sentTimes = await findSentPromptTimes(
				kit.internalAdapter,
				invoiceId,
			);
			expect(sentTimes).toHaveLength(3);
			const nowAt = sentTimes[2]!;
			const capped = planNextRetry({
				code: "payment_initiation_failed",
				attempt: 3,
				failedAt: nowAt,
				firstFailureAt: sentTimes[0]!,
				zone: "Africa/Nairobi",
				invoiceId,
				config: context.dunning,
				sentPrompts: sentTimes,
			});
			const nairobiDay = (at: Date) =>
				new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(
					at,
				);
			const nextAttemptAt = capped.nextAttemptAt;
			expect(nextAttemptAt).not.toBeNull();
			expect(
				nextAttemptAt !== null && nairobiDay(nextAttemptAt) > nairobiDay(nowAt),
			).toBe(true);

			const noMethod = await seedOpenSubscriptionInvoice(false);
			await handleInvoiceAutoCharge(
				context,
				// SAFETY: auto-charge handler reads only job.id and job.data.
				{
					id: `ac-no-pm-${noMethod.invoiceId}`,
					data: {
						type: "auto_charge",
						data: { invoice_id: noMethod.invoiceId },
					},
				} as Job<InvoiceJobData>,
				kit.internalAdapter,
				queues,
				kit.adapter,
			);
			expect(classifyRetryCode("NO_PAYMENT_METHOD")).toBe("stop");
			expect(
				await kit.internalAdapter.findPaymentIntentsByInvoice(
					noMethod.invoiceId,
				),
			).toHaveLength(0);
			const refusedInvoice = await kit.internalAdapter.findInvoiceById(
				noMethod.invoiceId,
			);
			expect(refusedInvoice?.auto_advance).toBe(false);
		});

		test("AC3, AC4, AC5, AC6: late duplicate successes mark attempt SUCCEEDED_LATE, keep 1 capture, create balance-funding intents per receipt, auto-refund on provider or keep balance on recorded, and leave real capture refundable untouched alongside in-flight merchant refund", async () => {
			let nextLookup: MockQueryOutcome = {
				status: "succeeded",
				receiptCode: "RCPT_AC3_REAL",
				amountBaseUnits: BigInt(AMOUNT),
				payer: PHONE,
			};
			const providerAdapter = makeMockAdapter(
				"provider",
				async () => nextLookup,
			);
			const recordedAdapter = makeMockAdapter(
				"recorded",
				async () => nextLookup,
			);
			const registry = new ProviderRegistry();
			registry.register(providerAdapter);
			const recordedRegistry = new ProviderRegistry();
			recordedRegistry.register(recordedAdapter);
			const neutralContext = buildContext(registry);
			const recordedContext = buildContext(recordedRegistry);

			const { invoiceId, customer } = await seedOpenSubscriptionInvoice();
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: AMOUNT,
				currency: Currency.KES,
				phone_number: PHONE,
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoiceId,
			});
			await kit.internalAdapter.updateInvoice(invoiceId, {
				payment_intent_id: intent.id,
			});

			const attempt1 = await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "DARAJA",
				network: "mpesa",
				flow: "PUSH_PROMPT",
				status: "FAILED",
				amount: AMOUNT,
				currency: Currency.KES,
				asset_id: Currency.KES,
				asset_symbol: Currency.KES,
				asset_decimals: 2,
				asset_unit: Currency.KES,
				asset_amount: BigInt(AMOUNT),
				asset_offset: 0n,
				asset_amount_received: 0n,
				provider_reference: "ws_CO_AC3_ATTEMPT_1",
				payer_type: "phone",
				payer_identifier: PHONE,
				account: "600000",
				raw: {},
			});
			const attempt2 = await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "DARAJA",
				network: "mpesa",
				flow: "PUSH_PROMPT",
				status: "FAILED",
				amount: AMOUNT,
				currency: Currency.KES,
				asset_id: Currency.KES,
				asset_symbol: Currency.KES,
				asset_decimals: 2,
				asset_unit: Currency.KES,
				asset_amount: BigInt(AMOUNT),
				asset_offset: 0n,
				asset_amount_received: 0n,
				provider_reference: "ws_CO_AC3_ATTEMPT_2",
				payer_type: "phone",
				payer_identifier: PHONE,
				account: "600000",
				raw: {},
			});
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.PROCESSING },
			);
			const attempt3 = await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "DARAJA",
				network: "mpesa",
				flow: "PUSH_PROMPT",
				status: "PENDING",
				amount: AMOUNT,
				currency: Currency.KES,
				asset_id: Currency.KES,
				asset_symbol: Currency.KES,
				asset_decimals: 2,
				asset_unit: Currency.KES,
				asset_amount: BigInt(AMOUNT),
				asset_offset: 0n,
				asset_amount_received: 0n,
				provider_reference: "ws_CO_AC3_ATTEMPT_3",
				payer_type: "phone",
				payer_identifier: PHONE,
				account: "600000",
				raw: {},
			});

			const deps = {
				context: neutralContext,
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				queues,
				apiVersion: DEFAULT_VERSION,
			};

			nextLookup = {
				status: "succeeded",
				receiptCode: "RCPT_AC3_REAL",
				amountBaseUnits: BigInt(AMOUNT),
				payer: PHONE,
			};
			await handleAttemptCheck(
				{ attempt_id: attempt3.id, network: "mpesa" },
				deps,
			);

			const paidIntent = (await kit.internalAdapter.findPaymentIntentById(
				intent.id,
			))!;
			expect(paidIntent.status).toBe(PaymentIntentStatus.SUCCEEDED);

			const merchantRefundCreated = await kit.internalAdapter.createRefund({
				payment_intent_id: paidIntent.id,
				customer_id: customer.id,
				amount: 50_000,
				currency: Currency.KES,
				reason: RefundReason.REQUESTED_BY_CUSTOMER,
				provider: "DARAJA",
				description: "Merchant partial refund in flight",
				idempotency_key: "merchant_refund_in_flight_ac5",
			});
			const merchantRefundInFlight =
				await kit.internalAdapter.updateRefundStatusIfCurrent(
					merchantRefundCreated.id,
					[RefundStatus.PENDING],
					{ status: RefundStatus.PROCESSING },
				);
			expect(merchantRefundInFlight?.status).toBe(RefundStatus.PROCESSING);

			nextLookup = {
				status: "succeeded",
				receiptCode: "RCPT_AC3_LATE_1",
				amountBaseUnits: BigInt(AMOUNT),
				payer: PHONE,
			};
			await handleAttemptCheck(
				{ attempt_id: attempt1.id, network: "mpesa" },
				deps,
			);

			await handleAttemptCheck(
				{ attempt_id: attempt1.id, network: "mpesa" },
				deps,
			);

			nextLookup = {
				status: "succeeded",
				receiptCode: "RCPT_AC6_LATE_2",
				amountBaseUnits: BigInt(AMOUNT),
				payer: PHONE,
			};
			await handleAttemptCheck(
				{ attempt_id: attempt2.id, network: "mpesa" },
				deps,
			);

			const { rows: captures } = await kit.pool.query<{ id: string }>(
				`select id from ledger_entries
				  where source_id = $1 and account = 'PROVIDER_CLEARING'`,
				[stripPrefix(paidIntent.id)],
			);
			expect(captures).toHaveLength(1);

			const allAttempts =
				await kit.internalAdapter.listPaymentAttemptsForIntent(paidIntent.id);
			expect(allAttempts.map((row) => row.status)).toEqual([
				"SUCCEEDED_LATE",
				"SUCCEEDED_LATE",
				"SUCCEEDED",
			]);

			const allCustomerIntents =
				await kit.internalAdapter.findPaymentIntentsByCustomer(customer.id);
			const duplicateIntents = allCustomerIntents.filter(
				(row) =>
					row.metadata?.kind === "balance_funding" &&
					row.metadata?.duplicate_of === paidIntent.id,
			);
			expect(duplicateIntents).toHaveLength(2);

			const receipt1 =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"mpesa",
					"RCPT_AC3_LATE_1",
				);
			const receipt2 =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"mpesa",
					"RCPT_AC6_LATE_2",
				);
			expect(receipt1).not.toBeNull();
			expect(receipt2).not.toBeNull();
			const dupFor1 = duplicateIntents.find(
				(row) =>
					row.metadata?.payment_receipt_id ===
					addPrefix("payment_receipts", receipt1!.id),
			);
			const dupFor2 = duplicateIntents.find(
				(row) =>
					row.metadata?.payment_receipt_id ===
					addPrefix("payment_receipts", receipt2!.id),
			);
			expect(dupFor1).toBeDefined();
			expect(dupFor2).toBeDefined();
			expect(receipt1?.payment_intent_id).toBe(stripPrefix(dupFor1!.id));
			expect(receipt2?.payment_intent_id).toBe(stripPrefix(dupFor2!.id));

			const ops = getAdapterOperations(kit.adapter);
			const autoRefunds1 = await ops.findAll("refunds", [
				{ field: "idempotency_key", value: "auto_refund_RCPT_AC3_LATE_1" },
			]);
			const autoRefunds2 = await ops.findAll("refunds", [
				{ field: "idempotency_key", value: "auto_refund_RCPT_AC6_LATE_2" },
			]);
			expect(autoRefunds1).toHaveLength(1);
			expect(autoRefunds2).toHaveLength(1);
			expect(autoRefunds1[0]?.payment_intent_id).toBe(stripPrefix(dupFor1!.id));
			expect(autoRefunds2[0]?.payment_intent_id).toBe(stripPrefix(dupFor2!.id));

			await kit.internalAdapter.updateRefundStatusIfCurrent(
				merchantRefundInFlight!.id,
				[RefundStatus.PROCESSING],
				{ status: RefundStatus.SUCCEEDED, succeeded_at: new Date() },
			);
			await kit.internalAdapter.updateRefundStatusIfCurrent(
				addPrefix("refunds", autoRefunds1[0]!.id),
				[RefundStatus.PROCESSING],
				{ status: RefundStatus.SUCCEEDED, succeeded_at: new Date() },
			);
			await kit.internalAdapter.updateRefundStatusIfCurrent(
				addPrefix("refunds", autoRefunds2[0]!.id),
				[RefundStatus.PROCESSING],
				{ status: RefundStatus.SUCCEEDED, succeeded_at: new Date() },
			);

			const realRefundable = await creditableOnPayment(
				kit.internalAdapter,
				kit.adapter,
				paidIntent,
			);
			expect(realRefundable).toBe(AMOUNT - 50_000);

			const recordedCustomer = await seedCustomer(false);
			const recordedIntent = await kit.internalAdapter.createPaymentIntent({
				amount: AMOUNT,
				currency: Currency.KES,
				phone_number: PHONE,
				customer_id: recordedCustomer.id,
			});
			const recordedLateAttempt =
				await kit.internalAdapter.createPaymentAttempt({
					payment_intent_id: recordedIntent.id,
					provider: "DARAJA",
					network: "mpesa",
					flow: "PUSH_PROMPT",
					status: "FAILED",
					amount: AMOUNT,
					currency: Currency.KES,
					asset_id: Currency.KES,
					asset_symbol: Currency.KES,
					asset_decimals: 2,
					asset_unit: Currency.KES,
					asset_amount: BigInt(AMOUNT),
					asset_offset: 0n,
					asset_amount_received: 0n,
					provider_reference: "rec_ref_1",
					payer_type: "phone",
					payer_identifier: PHONE,
					account: "600000",
					raw: {},
				});
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				recordedIntent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
			);
			await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: recordedIntent.id,
				provider: "DARAJA",
				network: "mpesa",
				flow: "PUSH_PROMPT",
				status: "SUCCEEDED",
				amount: AMOUNT,
				currency: Currency.KES,
				asset_id: Currency.KES,
				asset_symbol: Currency.KES,
				asset_decimals: 2,
				asset_unit: Currency.KES,
				asset_amount: BigInt(AMOUNT),
				asset_offset: 0n,
				asset_amount_received: BigInt(AMOUNT),
				provider_reference: "rec_ref_2",
				payer_type: "phone",
				payer_identifier: PHONE,
				account: "600000",
				raw: {},
			});

			nextLookup = {
				status: "succeeded",
				receiptCode: "RCPT_AC4_RECORDED",
				amountBaseUnits: BigInt(AMOUNT),
				payer: PHONE,
			};
			await handleAttemptCheck(
				{ attempt_id: recordedLateAttempt.id, network: "mpesa" },
				{ ...deps, context: recordedContext },
			);

			const recordedRefunds = await ops.findAll("refunds", [
				{ field: "customer_id", value: stripPrefix(recordedCustomer.id) },
			]);
			expect(recordedRefunds).toHaveLength(0);
			const { rows: balanceRows } = await kit.pool.query<{ balance: string }>(
				`select balance from customer_balances
				  where customer_id = $1 and currency = $2`,
				[stripPrefix(recordedCustomer.id), Currency.KES],
			);
			expect(Number(balanceRows[0]?.balance ?? 0)).toBe(AMOUNT);
		});

		test("AC7: dunning stops after uncollectibleAfterDays with intent FAILED and invoice UNCOLLECTIBLE, preserving legacy transitions and payment_intent_open_invoice_idx", async () => {
			expect(
				transitionPaymentIntent(PaymentIntentStatus.FAILED, {
					type: "CONFIRM",
				}),
			).toBe(PaymentIntentStatus.PROCESSING);
			expect(
				transitionPaymentIntent(PaymentIntentStatus.FAILED, {
					type: "PAYMENT_SUCCEEDED",
				}),
			).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(
				transitionPaymentIntent(PaymentIntentStatus.CANCELED, {
					type: "PAYMENT_SUCCEEDED",
				}),
			).toBe(PaymentIntentStatus.SUCCEEDED);

			const customer = await seedCustomer();
			const invoice = await kit.internalAdapter.createInvoice({
				currency: Currency.KES,
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			const invoiceId = stripPrefix(invoice.id);
			const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000);
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', collection_method = 'SEND_INVOICE',
				       auto_advance = true, subtotal = $2, total = $2, amount_due = $2,
				       due_date = $3, finalized_at = $3, updated_at = $3,
				       number = 'INV-AC7-' || right(replace(id::text, '-', ''), 10)
				 where id = $1`,
				[invoiceId, AMOUNT, tenDaysAgo],
			);
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: AMOUNT,
				currency: Currency.KES,
				phone_number: PHONE,
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoiceId,
			});
			await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "DARAJA",
				network: "mpesa",
				flow: "PUSH_PROMPT",
				status: "FAILED",
				amount: AMOUNT,
				currency: Currency.KES,
				asset_id: Currency.KES,
				asset_symbol: Currency.KES,
				asset_decimals: 2,
				asset_unit: Currency.KES,
				asset_amount: BigInt(AMOUNT),
				asset_offset: 0n,
				asset_amount_received: 0n,
				provider_reference: "ws_CO_AC7_1",
				payer_type: "phone",
				payer_identifier: PHONE,
				account: "600000",
				raw: {},
			});

			let duplicateBlocked = false;
			try {
				await kit.internalAdapter.createPaymentIntent({
					amount: AMOUNT,
					currency: Currency.KES,
					phone_number: PHONE,
					customer_id: customer.id,
					provider: "DARAJA",
					invoice_id: invoiceId,
				});
			} catch (error) {
				duplicateBlocked = violatesConstraint(
					error,
					"payment_intent_open_invoice_idx",
				);
			}
			expect(duplicateBlocked).toBe(true);

			const openInvoice =
				(await kit.internalAdapter.findInvoiceById(invoiceId))!;
			const outcome = await runInvoiceDunningAction(
				context,
				openInvoice,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);
			expect(outcome).toBe("uncollectible");

			const finalInvoice = await kit.internalAdapter.findInvoiceById(invoiceId);
			const finalIntent = await kit.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			expect(finalInvoice?.status).toBe(InvoiceStatus.UNCOLLECTIBLE);
			expect(finalIntent?.status).toBe(PaymentIntentStatus.FAILED);
		});

		test("stale Attempt 1 failure callback arriving while Attempt 2 is in-flight does not kill Attempt 2", async () => {
			const customer = await seedCustomer();
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: AMOUNT,
				currency: Currency.KES,
				phone_number: PHONE,
				customer_id: customer.id,
				provider: "DARAJA",
			});

			await callConfirmRoute({
				method: "POST",
				params: { id: intent.id },
				body: {},
				query: {},
				headers: { "idempotency-key": randomUUID() },
			});
			const firstAttempt = (
				await kit.internalAdapter.listPaymentAttemptsForIntent(intent.id)
			)[0]!;
			await kit.internalAdapter.updatePaymentAttemptStatusIfCurrent(
				firstAttempt.id,
				[firstAttempt.status],
				{
					status: "PENDING",
					provider_reference: "ws_CO_STALE_ATTEMPT_1",
					sent_at: new Date(),
				},
			);
			await handlePaymentCallbackDurable(
				{
					provider: "DARAJA",
					provider_account_id: "600000",
					payment_intent_id: intent.id,
					provider_transaction_id: "ws_CO_STALE_ATTEMPT_1",
					provider_event_id: "EVT_STALE_FAIL_1",
					provider_event_payload_hash: "hash_stale_fail_1",
					result_code: 1032,
					result_description: "Request cancelled by user",
					amount: AMOUNT,
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);

			await callConfirmRoute({
				method: "POST",
				params: { id: intent.id },
				body: {},
				query: {},
				headers: { "idempotency-key": randomUUID() },
			});
			const attemptsBeforeStale =
				await kit.internalAdapter.listPaymentAttemptsForIntent(intent.id);
			const secondAttempt = attemptsBeforeStale[1]!;
			await kit.internalAdapter.updatePaymentAttemptStatusIfCurrent(
				secondAttempt.id,
				[secondAttempt.status],
				{
					status: "PENDING",
					provider_reference: "ws_CO_LIVE_ATTEMPT_2",
					sent_at: new Date(),
				},
			);

			await handlePaymentCallbackDurable(
				{
					provider: "DARAJA",
					provider_account_id: "600000",
					payment_intent_id: intent.id,
					provider_transaction_id: "ws_CO_STALE_ATTEMPT_1",
					provider_event_id: "EVT_STALE_FAIL_1_DELAYED",
					provider_event_payload_hash: "hash_stale_fail_1_delayed",
					result_code: 1037,
					result_description: "DS timeout user cannot be reached",
					amount: AMOUNT,
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);

			const afterStale = await kit.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			const attemptsAfterStale =
				await kit.internalAdapter.listPaymentAttemptsForIntent(intent.id);
			expect(afterStale?.status).toBe(PaymentIntentStatus.PROCESSING);
			expect(attemptsAfterStale.map((row) => row.status)).toEqual([
				"FAILED",
				"PENDING",
			]);
		});

		test("POST /invoices/:id/pay retries cleanly on the same intent after Attempt 1 fails without event idempotency collision", async () => {
			const { invoiceId } = await seedOpenSubscriptionInvoice(true);
			const prefixedInvoiceId = addPrefix("invoices", invoiceId);

			await callPayInvoiceRoute({
				method: "POST",
				params: { id: prefixedInvoiceId },
				body: {},
				headers: { "idempotency-key": randomUUID() },
			});

			const afterFirstPay =
				await kit.internalAdapter.findPaymentIntentsByInvoice(invoiceId);
			expect(afterFirstPay).toHaveLength(1);
			const firstIntentId = afterFirstPay[0]!.id;
			await failLatestStkAttempt(firstIntentId);

			const afterFirstFail =
				await kit.internalAdapter.findPaymentIntentById(firstIntentId);
			expect(afterFirstFail?.status).toBe(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);

			await callPayInvoiceRoute({
				method: "POST",
				params: { id: prefixedInvoiceId },
				body: {},
				headers: { "idempotency-key": randomUUID() },
			});

			const afterSecondPay =
				await kit.internalAdapter.findPaymentIntentsByInvoice(invoiceId);
			expect(afterSecondPay).toHaveLength(1);
			expect(afterSecondPay[0]?.id).toBe(firstIntentId);
			expect(afterSecondPay[0]?.status).toBe(PaymentIntentStatus.PROCESSING);
			const attempts =
				await kit.internalAdapter.listPaymentAttemptsForIntent(firstIntentId);
			expect(attempts).toHaveLength(2);
			expect(attempts.map((row) => row.status)).toEqual(["FAILED", "STARTED"]);
		});
	},
);
