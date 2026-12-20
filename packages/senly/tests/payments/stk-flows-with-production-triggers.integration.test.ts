import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { generateTriggers } from "@senly/schema/engine";
import {
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	RefundStatus,
} from "@senly/shared";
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

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { RateLimitResult } from "@/core/api/middlewares/rate-limit";
import { confirmPaymentIntent } from "@/core/api/routes/payment-intents/index";
import { recoverPulledC2BTransaction } from "@/core/api/routes/providers/daraja-c2b";
import { senlySchema } from "@/core/db/schema";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	currentPromptRound,
	readAttemptRound,
} from "@/core/payments/attempts/attempt-rounds";
import {
	creditPaymentReceipt,
	findStkPaymentIntentForReceipt,
} from "@/core/payments/credit-payment-receipt";
import {
	resolveReversalTransactionId,
	stkAccountReference,
	stkReceiptNumber,
} from "@/core/payments/stk-receipt";
import type { ReversalRequest } from "@/core/providers/daraja/types";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handlePaymentCallbackDurable,
	handlePaymentInitiation,
	handlePaymentStatusCheck,
} from "@/core/queue/workers/payments";
import { handleRefundInitiation } from "@/core/queue/workers/refunds";
import { createRuntimeEvents } from "@/core/runtime/events";
import type {
	GenericEndpointContext,
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createPassThroughBreakers,
	stubDarajaReversal,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

import { seedStkPrompt, seedStkRound } from "../support/stk-prompt-attempts";

const paymentRegistry = createTestPaymentRegistry();

const skip = integrationUnavailableReason();
const breakers = createPassThroughBreakers();
const passthrough = createPaymentMiddleware(
	async (): Promise<RateLimitResult> => ({}),
);
const rateLimiters: RateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
	validate: passthrough,
};

describe.skipIf(skip !== null)(
	"STK payments on a database migrated with the production mutation guards (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			await kit.pool.query(
				generateTriggers({ dialect: "postgres", schema: senlySchema }).sql.join(
					"\n",
				),
			);
			redis = await createTestRedis();
			stubDarajaCollectEnv();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-stk-guards-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentRequestContext>({
				options: {
					version: DEFAULT_VERSION,
					redis: {
						get: async () => null,
						consumeAll: async (buckets) =>
							buckets.map(() => ({
								admitted: true,
								count: 0,
								remaining: 1,
								reset: Date.now(),
							})),
					},
				},
				secret: "guards-instance-secret-0123456789abcdef",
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
				requestId: "req_stk_guards",
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
					logWarning: () => {},
				},
				paymentRegistry,
			});
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		}, 120_000);

		beforeEach(async () => {
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		let seq = 0;
		const seedCustomer = async () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `guards-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedOpenInvoice = async (customerId: string, total: number) => {
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
				       finalized_at = now(), updated_at = now(), number = $3
				 where id = $2`,
				[total, stripPrefix(invoice.id), `INV-G-${seq}`],
			);
			return stripPrefix(invoice.id);
		};

		const seedStkIntent = async (
			customer: { id: string; phone_number?: string | null },
			invoiceId: string,
			amount: number,
		) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoiceId,
			});
			const id = stripPrefix(intent.id);
			const checkoutRequestId = `ws_CO_${id}`;
			await kit.pool.query(
				`update payment_intents set status = 'PROCESSING' where id = $1`,
				[id],
			);
			const round = await seedStkRound(kit, id);
			await seedStkPrompt(kit, id, checkoutRequestId, { key: round });
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[invoiceId, id],
			);
			return { id, checkoutRequestId, round };
		};

		const statusQueryClient = (checkoutRequestId: string) =>
			testDarajaAdapterFor({
				stkQuery: async () => ({
					ResponseCode: "0",
					ResponseDescription: "accepted",
					MerchantRequestID: `mr_${checkoutRequestId}`,
					CheckoutRequestID: checkoutRequestId,
					ResultCode: "0",
					ResultDesc: "The service request is processed successfully.",
				}),
			});

		const drainCallbacks = async (checkoutRequestId: string) => {
			for (;;) {
				const jobs = (
					await queues.payment.getJobs(["waiting", "delayed", "prioritized"])
				).filter((job) => job?.data.type === "callback");
				if (jobs.length === 0) return;
				for (const job of jobs) {
					if (!job || job.data.type !== "callback") continue;
					await job.remove();
					await handlePaymentCallbackDurable(
						job.data.data,
						context,
						kit.internalAdapter,
						kit.adapter,
						DEFAULT_VERSION,
						{
							queues,
							breakers,
							darajaAdapterFor: statusQueryClient(checkoutRequestId),
						},
					);
				}
			}
		};

		const settleByStatusQuery = async (stk: {
			id: string;
			checkoutRequestId: string;
			round: string;
		}) => {
			await handlePaymentStatusCheck(
				{
					payment_intent_id: stk.id,
					provider: "DARAJA",
					provider_account_id: "600000",
					provider_transaction_id: stk.checkoutRequestId,
					initiation_attempt: stk.round,
					attempt: 1,
					max_attempts: 3,
				},
				context,
				kit.internalAdapter,
				queues,
				breakers,
				statusQueryClient(stk.checkoutRequestId),
			);
			await drainCallbacks(stk.checkoutRequestId);
			const intent = await kit.internalAdapter.findPaymentIntentById(stk.id);
			const attempt = (
				await kit.internalAdapter.findLatestPaymentAttempts([stk.id])
			).get(addPrefix("payment_intents", stk.id));
			expect(intent?.status).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(stkReceiptNumber(attempt!)).toBeNull();
			return intent!;
		};

		const outcomeOf = async (work: Promise<unknown>) => {
			try {
				await work;
				return "ok";
			} catch (error) {
				const cause = error instanceof EndpointError ? error.cause : error;
				if (cause instanceof ApiError) return cause.errorCode;
				return cause instanceof Error
					? String(cause.cause ?? cause.message)
					: String(cause);
			}
		};

		test("the paybill record of an STK payment settled by the status query is stored and gives the payment its M-PESA receipt", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 2_600);
			const stk = await seedStkIntent(customer, invoiceId, 2_600);
			const intent = await settleByStatusQuery(stk);

			const outcome = await outcomeOf(
				recoverPulledC2BTransaction(
					partialFake<GenericEndpointContext>({ context }),
					{
						transaction_id: "QKGUARD001",
						trx_date: "",
						transaction_at: Date.now(),
						msisdn: customer.phone_number!.replace("+", ""),
						transaction_type: "Pay Bill Online",
						bill_ref_number: stkAccountReference(intent),
						amount: 2_600,
					},
				),
			);

			const { rows } = await kit.pool.query<{
				payment_intent_id: string | null;
			}>(
				"select payment_intent_id from payment_receipts where provider_transaction_id = 'QKGUARD001'",
			);
			expect({
				outcome,
				receipts: rows.map((row) => row.payment_intent_id),
				receiptOnIntent: stkReceiptNumber(
					(await kit.internalAdapter.findLatestPaymentAttempts([stk.id])).get(
						addPrefix("payment_intents", stk.id),
					)!,
				),
			}).toEqual({
				outcome: "ok",
				receipts: [stk.id],
				receiptOnIntent: "QKGUARD001",
			});
		});

		test("a paybill record whose account number was typed in upper case claims the STK payment", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 2_600);
			const stk = await seedStkIntent(customer, invoiceId, 2_600);
			const intent = await settleByStatusQuery(stk);

			await outcomeOf(
				recoverPulledC2BTransaction(
					partialFake<GenericEndpointContext>({ context }),
					{
						transaction_id: "QKUPPER001",
						trx_date: "",
						transaction_at: Date.now(),
						msisdn: customer.phone_number!.replace("+", ""),
						transaction_type: "Pay Bill",
						bill_ref_number: stkAccountReference(intent).toUpperCase(),
						amount: 2_600,
					},
				),
			);

			const { rows } = await kit.pool.query<{
				payment_intent_id: string | null;
			}>(
				"select payment_intent_id from payment_receipts where provider_transaction_id = 'QKUPPER001'",
			);
			expect({
				receipts: rows.map((row) => row.payment_intent_id),
				receiptOnIntent: stkReceiptNumber(
					(await kit.internalAdapter.findLatestPaymentAttempts([stk.id])).get(
						addPrefix("payment_intents", stk.id),
					)!,
				),
			}).toEqual({ receipts: [stk.id], receiptOnIntent: "QKUPPER001" });
		});

		test("a refund of an STK payment finds the paybill receipt whose account number was typed in upper case", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 2_600);
			const stk = await seedStkIntent(customer, invoiceId, 2_600);
			const intent = await settleByStatusQuery(stk);
			const msisdn = customer.phone_number!.replace("+", "");
			await kit.internalAdapter.createPaymentReceipt({
				provider: "DARAJA",
				provider_transaction_id: "QKUPPER002",
				payment_reference: stkAccountReference(intent).toUpperCase(),
				amount: 2_600,
				currency: Currency.KES,
				provider_transaction_time: "",
				occurred_at: Math.floor(Date.now() / 1000),
				account: "600000",
				payer_phone_number: msisdn,
				normalized_payer_phone_number: msisdn,
				payer_is_masked: false,
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "2600",
			});

			// SAFETY: PaymentIntentResponse from findPaymentIntentById carries all fields read by resolveReversalTransactionId.
			expect(
				await resolveReversalTransactionId(
					context,
					kit.adapter,
					intent as never,
					{ apiVersion: DEFAULT_VERSION },
				),
			).toBe("QKUPPER002");
		});

		test.each([
			{
				case: "visible digits that fit the intent phone",
				mask: (phone: string) => `${phone.slice(0, 6)}***${phone.slice(9)}`,
				claimed: false,
			},
			{
				case: "visible digits that differ from the intent phone",
				mask: (phone: string) => `254711***${phone.slice(9)}`,
				claimed: false,
			},
			{
				case: "a hash instead of digits",
				mask: () =>
					"2b2a5c0e1e4e0b3b6f7d4f2a8c9e1d3f5a7b9c0d2e4f6a8b0c1d3e5f7a9b1c3d",
				claimed: false,
			},
		])(
			"a paybill record with a masked MSISDN of $case $claimed claims the STK payment",
			async ({ mask, claimed }) => {
				const customer = await seedCustomer();
				const invoiceId = await seedOpenInvoice(customer.id, 2_600);
				const stk = await seedStkIntent(customer, invoiceId, 2_600);
				const intent = await settleByStatusQuery(stk);
				const transId = claimed ? "QKMASKOK01" : "QKMASKBAD1";

				await outcomeOf(
					recoverPulledC2BTransaction(
						partialFake<GenericEndpointContext>({ context }),
						{
							transaction_id: transId,
							trx_date: "",
							transaction_at: Date.now(),
							msisdn: mask(customer.phone_number!.replace("+", "")),
							transaction_type: "Pay Bill Online",
							bill_ref_number: stkAccountReference(intent),
							amount: 2_600,
						},
					),
				);

				const { rows } = await kit.pool.query<{
					payment_intent_id: string | null;
				}>(
					"select payment_intent_id from payment_receipts where provider_transaction_id = $1",
					[transId],
				);
				expect({
					receipts: rows.map((row) => row.payment_intent_id),
					receiptOnIntent: stkReceiptNumber(
						(await kit.internalAdapter.findLatestPaymentAttempts([stk.id])).get(
							addPrefix("payment_intents", stk.id),
						)!,
					),
				}).toEqual(
					claimed
						? { receipts: [stk.id], receiptOnIntent: transId }
						: { receipts: [null], receiptOnIntent: null },
				);
			},
		);

		test("a hashed-MSISDN receipt confirmed with a full payer number claims only the STK intent of that phone", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 2_600);
			const stk = await seedStkIntent(customer, invoiceId, 2_600);
			const intent = await settleByStatusQuery(stk);
			const phone = customer.phone_number!.replace("+", "");
			const receipt = {
				provider_transaction_id: "QKCONF0001",
				payment_reference: stkAccountReference(intent),
				amount: 2_600,
				payer_phone_number:
					"2b2a5c0e1e4e0b3b6f7d4f2a8c9e1d3f5a7b9c0d2e4f6a8b0c1d3e5f7a9b1c3d",
				payer_is_masked: true,
				occurred_at: Math.floor(Date.now() / 1000),
			};

			const found = (normalized: string | null) =>
				findStkPaymentIntentForReceipt(kit.adapter, {
					...receipt,
					normalized_payer_phone_number: normalized,
				});

			expect({
				confirmedSamePhone: await found(phone),
				confirmedOtherPhone: await found("254711999888"),
				unconfirmed: await found(null),
			}).toEqual({
				confirmedSamePhone: stk.id,
				confirmedOtherPhone: null,
				unconfirmed: null,
			});
		});

		test("a hashed-MSISDN paybill receipt is neither claimed by a refund nor creditable on top of the STK payment", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 2_600);
			const stk = await seedStkIntent(customer, invoiceId, 2_600);
			const intent = await settleByStatusQuery(stk);
			const receipt = await kit.internalAdapter.createPaymentReceipt({
				provider: "DARAJA",
				provider_transaction_id: "QKHASHGD01",
				payment_reference: stkAccountReference(intent),
				amount: 2_600,
				currency: Currency.KES,
				provider_transaction_time: "",
				occurred_at: Math.floor(Date.now() / 1000),
				account: "600000",
				payer_phone_number:
					"2b2a5c0e1e4e0b3b6f7d4f2a8c9e1d3f5a7b9c0d2e4f6a8b0c1d3e5f7a9b1c3d",
				payer_is_masked: true,
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "2600",
			});

			// SAFETY: PaymentIntentResponse from findPaymentIntentById carries all fields read by resolveReversalTransactionId.
			const reversal = await resolveReversalTransactionId(
				context,
				kit.adapter,
				intent as never,
				{ apiVersion: DEFAULT_VERSION },
			);
			const credit = await outcomeOf(
				creditPaymentReceipt(
					kit.internalAdapter,
					kit.adapter,
					{ receiptId: receipt.id, customerId: customer.id },
					{ apiVersion: DEFAULT_VERSION, requestId: "req_hash_guard" },
				),
			);

			expect({ reversal, credit }).toEqual({
				reversal: null,
				credit: "PAYMENT_RECEIPT_ALREADY_APPLIED",
			});
		});

		test("a refund of an STK payment settled by the status query reverses its stored paybill receipt", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 2_600);
			const stk = await seedStkIntent(customer, invoiceId, 2_600);
			const intent = await settleByStatusQuery(stk);
			const msisdn = customer.phone_number!.replace("+", "");
			await kit.internalAdapter.createPaymentReceipt({
				provider: "DARAJA",
				provider_transaction_id: "QKGUARD002",
				payment_reference: stkAccountReference(intent),
				amount: 2_600,
				currency: Currency.KES,
				provider_transaction_time: "",
				occurred_at: Math.floor(Date.now() / 1000),
				account: "600000",
				payer_phone_number: msisdn,
				normalized_payer_phone_number: msisdn,
				payer_is_masked: false,
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "2600",
			});
			const refund = await kit.internalAdapter.createRefund({
				payment_intent_id: stk.id,
				customer_id: customer.id,
				amount: 2_600,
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

			const outcome = await outcomeOf(
				handleRefundInitiation(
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
				),
			);

			expect({
				outcome,
				reversed: reverse.mock.calls.map(([input]) => input.transaction_id),
			}).toEqual({ outcome: "ok", reversed: ["QKGUARD002"] });
		});

		test("an STK prompt Daraja accepts after the merchant canceled the intent keeps its CheckoutRequestID on the intent", async () => {
			const customer = await seedCustomer();
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: customer.phone_number!,
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const confirmed = await kit.internalAdapter.confirmPaymentIntent(
				intent.id,
			);
			const client = {
				stkPush: async () => {
					await kit.pool.query(
						"update payment_intents set status = 'CANCELED', canceled_at = now() where id = $1",
						[stripPrefix(intent.id)],
					);
					return {
						MerchantRequestID: "mr_after_cancel",
						CheckoutRequestID: "ws_CO_after_cancel",
						ResponseCode: "0",
						ResponseDescription: "Accepted",
						CustomerMessage: "Accepted",
					};
				},
			};

			await handlePaymentInitiation(
				{
					payment_intent_id: confirmed!.id,
					provider: "DARAJA",
					provider_account_id: "default",
					amount: 1_000,
					currency: Currency.KES,
					initiation_attempt: currentPromptRound(
						await readAttemptRound(kit.internalAdapter, confirmed!.id),
					),
				},
				context,
				kit.internalAdapter,
				queues,
				breakers,
				testDarajaAdapterFor(client),
			);

			const stored = await kit.internalAdapter.findPaymentIntentById(intent.id);
			const attempt = (
				await kit.internalAdapter.findLatestPaymentAttempts([intent.id])
			).get(intent.id);
			expect({
				status: stored?.status,
				reference: attempt?.provider_reference ?? null,
			}).toEqual({
				status: PaymentIntentStatus.CANCELED,
				reference: "ws_CO_after_cancel",
			});
		});

		test("a confirm with a new phone number for an intent canceled while the confirm waited is refused as canceled", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 1_000);
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: customer.phone_number!,
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoiceId,
			});
			const cancelingAdapter = {
				...kit.internalAdapter,
				lockInvoice: async (id: string) => {
					await kit.pool.query(
						"update payment_intents set status = 'CANCELED', canceled_at = now() where id = $1",
						[stripPrefix(intent.id)],
					);
					return kit.internalAdapter.lockInvoice(id);
				},
			};

			// SAFETY: DirectEndpoint invokes the better-call endpoint directly in tests.
			const outcome = await outcomeOf(
				(confirmPaymentIntent(rateLimiters) as DirectEndpoint)({
					method: "POST",
					params: { id: intent.id },
					query: {},
					body: { phone_number: "+254799000111" },
					headers: { "idempotency-key": randomUUID() },
					context: { ...context, internalAdapter: cancelingAdapter },
					asResponse: true,
				}),
			);

			expect(outcome).toBe("PAYMENT_INTENT_ALREADY_CANCELED");
		});
	},
);
