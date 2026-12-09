import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	CollectionMethod,
	Currency,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
	RefundStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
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

import {
	confirmMatchedDarajaC2BPayment,
	recoverPulledC2BTransaction,
} from "@/core/api/routes/providers/daraja-c2b";
import { BALANCE_FUNDING_INTENT_KIND } from "@/core/customer-balance";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import {
	currentPromptRound,
	readAttemptRound,
} from "@/core/payments/attempts/attempt-rounds";
import {
	AWAITING_RECEIPT_SINCE,
	sumRefundAmountHeld,
} from "@/core/payments/refund-reversal-claim";
import {
	stkAccountReference,
	stkReceiptNumber,
} from "@/core/payments/stk-receipt";
import { DARAJA_PROVIDER_ID } from "@/core/providers/daraja";
import { quantizeToShillingMinorUnits } from "@/core/providers/daraja/money-scale";
import {
	buildC2BConfirmationFromPull,
	processC2BConfirmation,
	processStkCallback,
	processTransactionStatusResult,
} from "@/core/providers/daraja/process";
import {
	installDarajaSettings,
	requireDarajaSettings,
} from "@/core/providers/daraja/settings";
import { formatDarajaTimestamp } from "@/core/providers/daraja/time";
import type {
	DarajaClient,
	ReversalRequest,
} from "@/core/providers/daraja/types";
import { readProviderEnvironment } from "@/core/providers/load";
import { refundSendJobId } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import { handleRefundSend } from "@/core/queue/workers/neutral-refunds";
import {
	handlePaymentCallbackDurable,
	handlePaymentStatusCheck,
	handlePaymentStatusPoll,
	handlePaymentInitiation,
	lateStkPromptChecker,
} from "@/core/queue/workers/payments";
import { handleRefundInitiation } from "@/core/queue/workers/refunds";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type {
	GenericEndpointContext,
	PaymentContext,
} from "@/core/types/context";
import type {
	AttemptCheckJobData,
	InternalQueues,
	PaymentCallbackJobData,
	PaymentJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createDarajaRegistry,
	createPassThroughBreakers,
	createTestDarajaAdapter,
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
import { confirmedBy } from "@/test-support/settle-check";
import {
	seedStkPrompt,
	seedStkRound,
} from "@/test-support/stk-prompt-attempts";
import type { JsonObject } from "@/test-support/test-clock-harness";

const paymentRegistry = createTestPaymentRegistry();

const skip = integrationUnavailableReason();

const mulberry32 = (seed: number) => () => {
	seed |= 0;
	seed = (seed + 0x6d2b79f5) | 0;
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const breakers = createPassThroughBreakers();

describe.skipIf(skip !== null)(
	"Daraja rail under duplicates, reordering and concurrency (real PostgreSQL + Redis)",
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
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-rail-stress-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentContext & { requestId: string }>({
				options: {
					version: DEFAULT_VERSION,
					redis: ioRedisAdapter({
						client: raw,
						keyPrefix: `rail-stress-${Date.now()}:`,
					}),
				},
				secret: "rail-stress-instance-secret-0123456789",
				dunning: DEFAULT_DUNNING_CONFIG,
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				requestId: "req_rail_stress",
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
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
			darajaStkOutcome.clear();
			transactionStatusQueries.length = 0;
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		const darajaStkOutcome = new Map<string, string>();
		const transactionStatusQueries: string[] = [];
		const stkPhone = new Map<string, string>();
		const stkQueryClient = testDarajaAdapterFor({
			stkQuery: async ({ checkout_request_id }) => ({
				ResponseCode: "0",
				ResponseDescription: "accepted",
				MerchantRequestID: `mr_${checkout_request_id}`,
				CheckoutRequestID: checkout_request_id,
				ResultCode: darajaStkOutcome.get(checkout_request_id) ?? "4999",
				ResultDesc: "STK query result",
			}),
			transactionStatusQuery: async (request) => {
				transactionStatusQueries.push(request.transaction_id ?? "");
				return {
					OriginatorConversationID: `oc_status_${request.transaction_id}`,
					ConversationID: `AG_status_${request.transaction_id}`,
					ResponseCode: "0",
					ResponseDescription: "Accept the service request successfully.",
				};
			},
		});

		let seq = 0;
		const seedCustomer = async () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `rail-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedOpenInvoice = async (customerId: string, total: number) => {
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
				       vat_basis = 'cash', finalized_at = now(), updated_at = now(),
				       number = 'INV-' || upper(right(replace(id::text, '-', ''), 12))
				 where id = $2`,
				[total, stripPrefix(invoice.id)],
			);
			const { rows } = await kit.pool.query<{ number: string }>(
				"select number from invoices where id = $1",
				[stripPrefix(invoice.id)],
			);
			return { id: stripPrefix(invoice.id), number: rows[0]!.number };
		};

		const seedStkIntent = async (
			customer: { id: string; phone_number?: string | null },
			invoiceId: string,
			amount: number,
		) => {
			const intent = await kit.internalAdapter.createPaymentIntent(
				{
					amount,
					currency: Currency.KES,
					phone_number: customer.phone_number ?? "+254700000000",
					customer_id: customer.id,
					provider: "DARAJA",
					invoice_id: invoiceId,
				},
				{ receivedPayment: true },
			);
			const id = stripPrefix(intent.id);
			const checkoutRequestId = `ws_CO_${id}`;
			await kit.pool.query(
				"update payment_intents set status = 'PROCESSING' where id = $1",
				[id],
			);
			const round = await seedStkRound(kit, id);
			await seedStkPrompt(kit, id, checkoutRequestId, { key: round });
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[invoiceId, id],
			);
			const payer = await kit.internalAdapter.findPaymentIntentPayer(id);
			stkPhone.set(
				checkoutRequestId,
				(payer?.phone_number ?? "").replace("+", ""),
			);
			return { id, checkoutRequestId, round };
		};

		const stkBody = (
			checkoutRequestId: string,
			resultCode: number,
			amountMinor: number,
			receipt: string,
			phone: string | number = Number(stkPhone.get(checkoutRequestId)),
		) => ({
			Body: {
				stkCallback: {
					MerchantRequestID: `mr_${checkoutRequestId}`,
					CheckoutRequestID: checkoutRequestId,
					ResultCode: resultCode,
					ResultDesc: resultCode === 0 ? "Success" : "Request cancelled",
					...(resultCode === 0 && {
						CallbackMetadata: {
							Item: [
								{ Name: "Amount", Value: amountMinor / 100 },
								{ Name: "MpesaReceiptNumber", Value: receipt },
								{ Name: "TransactionDate", Value: 20261011120000 },
								{ Name: "PhoneNumber", Value: phone },
							],
						},
					}),
				},
			},
		});

		const runCallbackJob = (data: PaymentCallbackJobData) =>
			handlePaymentCallbackDurable(
				data,
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
				{ queues, breakers, darajaAdapterFor: stkQueryClient },
			);

		const pendingCallbacks = async () => {
			const callbacks: {
				job: { remove: () => Promise<void> };
				data: PaymentCallbackJobData;
			}[] = [];
			for (const job of await queues.payment.getJobs([
				"waiting",
				"delayed",
				"prioritized",
			])) {
				if (job?.data.type === "callback") {
					callbacks.push({ job, data: job.data.data });
				}
			}
			return callbacks;
		};

		const drainCallbacks = async () => {
			let ran = 0;
			for (;;) {
				const callbacks = await pendingCallbacks();
				if (callbacks.length === 0) return ran;
				for (const { job, data } of callbacks) {
					await job.remove();
					await runCallbackJob(data);
					ran++;
				}
			}
		};

		const deliverStk = async (body: ReturnType<typeof stkBody>) => {
			darajaStkOutcome.set(
				body.Body.stkCallback.CheckoutRequestID,
				String(body.Body.stkCallback.ResultCode),
			);
			await processStkCallback(context, body);
			return drainCallbacks();
		};

		const deliverStkWithConfirmedReceipt = async (
			body: ReturnType<typeof stkBody>,
		) => {
			darajaStkOutcome.set(
				body.Body.stkCallback.CheckoutRequestID,
				String(body.Body.stkCallback.ResultCode),
			);
			await processStkCallback(context, body);
			for (const { job, data } of await pendingCallbacks()) {
				await job.remove();
				await runCallbackJob(data);
				await runCallbackJob({ ...data, receipt_verified: true });
			}
			return drainCallbacks();
		};

		const c2bConfirm = async (args: {
			transId: string;
			billRef: string;
			amountMinor: number;
			msisdn: string;
		}) => {
			const body = buildC2BConfirmationFromPull({
				transaction_id: args.transId,
				trx_date: "2026-10-11 12:00:00",
				transaction_at: Date.UTC(2026, 9, 11, 9, 0, 0),
				msisdn: args.msisdn,
				transaction_type: "Pay Bill",
				bill_ref_number: args.billRef,
				amount: args.amountMinor,
			});
			const result = await processC2BConfirmation(context, body);
			if (result.matched && result.invoice_id) {
				await confirmMatchedDarajaC2BPayment(
					partialFake<GenericEndpointContext>({ context, body }),
					result,
					result.callback.normalized_msisdn ?? result.callback.msisdn,
					confirmedBy("transaction_status"),
				);
			} else if (!result.duplicate) {
				await recoverPulledC2BTransaction(
					partialFake<GenericEndpointContext>({ context }),
					{
						transaction_id: args.transId,
						trx_date: "2026-10-11 12:00:00",
						transaction_at: Date.UTC(2026, 9, 11, 9, 0, 0),
						msisdn: args.msisdn,
						transaction_type: "Pay Bill",
						bill_ref_number: args.billRef,
						amount: args.amountMinor,
					},
				);
			}
			return result;
		};

		const invoiceRow = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				amount_paid: number;
				payment_intent_id: string | null;
			}>(
				"select status, amount_paid::int, payment_intent_id from invoices where id = $1",
				[invoiceId],
			);
			return rows[0]!;
		};

		const intentRow = async (intentId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				provider_transaction_id: string | null;
			}>(
				"select pi.status, a.provider_reference as provider_transaction_id from payment_intents pi left join payment_attempts a on a.id = pi.latest_attempt_id where pi.id = $1",
				[intentId],
			);
			return rows[0]!;
		};

		const latestAttemptStatus = async (intentId: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select a.status from payment_intents pi join payment_attempts a on a.id = pi.latest_attempt_id where pi.id = $1",
				[intentId],
			);
			return rows[0]?.status;
		};

		const capturedMinor = async () => {
			const { rows } = await kit.pool.query<{ total: string | null }>(
				`select sum(amount)::text as total from ledger_entries
				  where source_type = 'payment_intent' and account = 'PROVIDER_CLEARING' and direction = 'DEBIT'`,
			);
			return Number(rows[0]?.total ?? 0);
		};

		const captureGroupsPerIntent = async () => {
			const { rows } = await kit.pool.query<{ source_id: string; n: number }>(
				`select source_id, count(distinct entry_group_id)::int as n from ledger_entries
				  where source_type = 'payment_intent' group by source_id`,
			);
			return new Map(rows.map((row) => [row.source_id, row.n]));
		};

		const refundsFor = async (intentId: string) => {
			const { rows } = await kit.pool.query<{
				amount: number;
				status: string;
			}>("select amount, status from refunds where payment_intent_id = $1", [
				intentId,
			]);
			return rows;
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
				testDarajaAdapterFor({
					stkQuery: async () => ({
						ResponseCode: "0",
						ResponseDescription: "accepted",
						MerchantRequestID: "mr",
						CheckoutRequestID: stk.checkoutRequestId,
						ResultCode: "0",
						ResultDesc: "The service request is processed successfully.",
					}),
				}),
			);
			await drainCallbacks();
			const intent = await kit.internalAdapter.findPaymentIntentById(stk.id);
			expect(intent?.status).toBe(PaymentIntentStatus.SUCCEEDED);
			return intent!;
		};

		const recordPulled = (args: {
			transId: string;
			billRef: string;
			amountMinor: number;
			msisdn: string;
			atMs?: number;
		}) =>
			recoverPulledC2BTransaction(
				partialFake<GenericEndpointContext>({ context }),
				{
					transaction_id: args.transId,
					trx_date: "",
					transaction_at: args.atMs ?? Date.now(),
					msisdn: args.msisdn,
					transaction_type: "Pay Bill Online",
					bill_ref_number: args.billRef,
					amount: args.amountMinor,
				},
			);

		const startRefund = async (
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
			return refund.id;
		};

		const stubReverse = () => {
			const reverse = vi.fn(async (input: ReversalRequest) => ({
				OriginatorConversationID: `oc_${input.transaction_id}`,
				ConversationID: "c_1",
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
			}));
			stubDarajaReversal(paymentRegistry, reverse);
			return reverse;
		};

		const confirmReceiptByTransactionStatus = async (
			receipt: string,
			amountMinor: number,
			phone: string,
		) => {
			const result = await processTransactionStatusResult(context, {
				Result: {
					ConversationID: `AG_status_${receipt}`,
					OriginatorConversationID: `oc_status_${receipt}`,
					ResultCode: 0,
					ResultDesc: "The service request is processed successfully.",
					ResultType: 0,
					TransactionID: receipt,
					ResultParameters: {
						ResultParameter: [
							{ Key: "ReceiptNo", Value: receipt },
							{ Key: "TransactionStatus", Value: "Completed" },
							{ Key: "Amount", Value: (amountMinor / 100).toFixed(2) },
							{ Key: "DebitPartyName", Value: `${phone} - WANJIRU` },
							{
								Key: "FinalisedTime",
								Value: formatDarajaTimestamp(Date.now()),
							},
						],
					},
				},
			});
			await drainCallbacks();
			return result;
		};

		const initiateRefund = (refundId: string) =>
			handleRefundInitiation(
				{
					refund_id: refundId,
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

		const sendRefund = (
			refundId: string,
			reverse: DarajaClient["reversalRequest"],
		) =>
			handleRefundSend(
				{ refund_id: refundId },
				{
					context: {
						...context,
						paymentRegistry: createDarajaRegistry(
							createTestDarajaAdapter({ reversalRequest: reverse }),
						),
					},
					adapter: kit.adapter,
					internalAdapter: kit.internalAdapter,
					queues,
					apiVersion: DEFAULT_VERSION,
				},
			);

		const queuedRefundSends = async () =>
			(await queues.payment.getJobs(["waiting", "delayed", "prioritized"]))
				.flatMap((job) =>
					job?.data.type === "refund_send"
						? [stripPrefix(job.data.data.refund_id)]
						: [],
				)
				.toSorted();

		const refundRow = async (refundId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				last_error: JsonObject | null;
				provider_reference: string | null;
				provider_metadata: JsonObject | null;
			}>(
				"select status, last_error, provider_reference, provider_metadata from refunds where id = $1",
				[stripPrefix(refundId)],
			);
			return rows[0]!;
		};

		const receiptHolder = async (transId: string) => {
			const { rows } = await kit.pool.query<{
				payment_intent_id: string | null;
			}>(
				"select payment_intent_id from payment_receipts where provider_transaction_id = $1",
				[transId],
			);
			return rows[0]?.payment_intent_id;
		};

		test("an STK callback with a MerchantRequestID the push did not return is never queued", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 5_000);
			const stk = await seedStkIntent(customer, invoice.id, 5_000);
			darajaStkOutcome.set(stk.checkoutRequestId, "0");
			const forged = stkBody(stk.checkoutRequestId, 0, 5_000, "QKFORGED01");
			forged.Body.stkCallback.MerchantRequestID = "mr_guessed";

			expect(await processStkCallback(context, forged)).toMatchObject({
				matched: false,
				rejection: "merchant_request_mismatch",
			});
			expect(
				await processStkCallback(
					context,
					stkBody("ws_CO_unknown", 0, 5_000, "QKFORGED02", 254700000001),
				),
			).toMatchObject({
				matched: false,
				rejection: "unknown_checkout_request",
			});
			expect(await pendingCallbacks()).toEqual([]);
			expect((await intentRow(stk.id)).status).toBe("PROCESSING");
		});

		test("an STK success callback settles only after the STK query reports ResultCode 0", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 5_000);
			const stk = await seedStkIntent(customer, invoice.id, 5_000);
			await processStkCallback(
				context,
				stkBody(stk.checkoutRequestId, 0, 5_000, "QKVERIFY01"),
			);
			const [callback] = await pendingCallbacks();
			expect(callback?.data.verify_with_provider).toBe(true);
			await callback!.job.remove();

			await expect(
				handlePaymentCallbackDurable(
					callback!.data,
					context,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
				),
			).rejects.toThrow(/needs Daraja verification/);

			await runCallbackJob(callback!.data);
			expect((await intentRow(stk.id)).status).toBe("PROCESSING");
			const retry = await queues.payment.getJob(
				`cb-${callback!.data.provider_event_id}-v1`,
			);
			expect(retry?.opts.delay).toBe(30_000);
			expect(retry?.data).toMatchObject({
				type: "callback",
				data: { verify_with_provider: true, verification_attempt: 1 },
			});

			darajaStkOutcome.set(stk.checkoutRequestId, "0");
			expect(await drainCallbacks()).toBe(1);
			expect((await intentRow(stk.id)).status).toBe("SUCCEEDED");
			expect(await invoiceRow(invoice.id)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 5_000,
			});
		});

		test("an STK payment above the amount the invoice now owes pays the invoice and refunds the excess", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 5_000);
			const stk = await seedStkIntent(customer, invoice.id, 5_000);
			await kit.pool.query(
				"update invoices set total = 3000, amount_due = 3000 where id = $1",
				[invoice.id],
			);

			await deliverStk(stkBody(stk.checkoutRequestId, 0, 5_000, "QKOVERPAY1"));

			expect({
				intent: (await intentRow(stk.id)).status,
				invoice: await invoiceRow(invoice.id),
				refunds: await refundsFor(stk.id),
				captured: await capturedMinor(),
			}).toEqual({
				intent: "SUCCEEDED",
				invoice: {
					status: InvoiceStatus.PAID,
					amount_paid: 3_000,
					payment_intent_id: stk.id,
				},
				refunds: [{ amount: 2_000, status: RefundStatus.PROCESSING }],
				captured: 5_000,
			});
		});

		test("an excess of KES 20.50 refunds KES 20; M-PESA reverses whole shillings only", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 5_000);
			const stk = await seedStkIntent(customer, invoice.id, 5_000);
			await kit.pool.query(
				"update invoices set total = 2950, amount_due = 2950 where id = $1",
				[invoice.id],
			);

			await deliverStk(stkBody(stk.checkoutRequestId, 0, 5_000, "QKOVERPAY2"));

			expect({
				invoice: await invoiceRow(invoice.id),
				refunds: await refundsFor(stk.id),
			}).toEqual({
				invoice: {
					status: InvoiceStatus.PAID,
					amount_paid: 2_950,
					payment_intent_id: stk.id,
				},
				refunds: [{ amount: 2_000, status: RefundStatus.PROCESSING }],
			});
		});

		test("an STK callback Daraja never confirms is dropped after the last re-query", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 5_000);
			const stk = await seedStkIntent(customer, invoice.id, 5_000);
			await processStkCallback(
				context,
				stkBody(stk.checkoutRequestId, 0, 5_000, "QKVERIFY02"),
			);
			const [callback] = await pendingCallbacks();
			await callback!.job.remove();

			await runCallbackJob({ ...callback!.data, verification_attempt: 4 });

			expect(await pendingCallbacks()).toEqual([]);
			expect((await intentRow(stk.id)).status).toBe("PROCESSING");
		});

		test("an STK success callback that Daraja reports as cancelled fails the attempt and reopens the intent", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 7_000);
			const stk = await seedStkIntent(customer, invoice.id, 7_000);
			darajaStkOutcome.set(stk.checkoutRequestId, "1032");

			await processStkCallback(
				context,
				stkBody(stk.checkoutRequestId, 0, 7_000, "QKFORGED03"),
			);
			expect(await drainCallbacks()).toBe(2);

			expect((await intentRow(stk.id)).status).toBe("REQUIRES_CONFIRMATION");
			expect(await latestAttemptStatus(stk.id)).toBe("FAILED");
			expect((await invoiceRow(invoice.id)).status).toBe(InvoiceStatus.OPEN);
			expect(await capturedMinor()).toBe(0);
		});

		test("an STK failure callback that Daraja reports as paid settles from the query", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 6_000);
			const stk = await seedStkIntent(customer, invoice.id, 6_000);
			darajaStkOutcome.set(stk.checkoutRequestId, "0");

			await processStkCallback(
				context,
				stkBody(stk.checkoutRequestId, 1032, 0, ""),
			);
			expect(await drainCallbacks()).toBe(2);

			expect((await intentRow(stk.id)).status).toBe("SUCCEEDED");
			expect((await invoiceRow(invoice.id)).status).toBe(InvoiceStatus.PAID);
		});

		test("an STK success callback from another phone is refused; a masked phone is not compared", async () => {
			const customer = await seedCustomer();
			const other = await seedOpenInvoice(customer.id, 3_000);
			const otherStk = await seedStkIntent(customer, other.id, 3_000);
			const masked = await seedOpenInvoice(customer.id, 3_000);
			const maskedStk = await seedStkIntent(customer, masked.id, 3_000);

			await deliverStk(
				stkBody(
					otherStk.checkoutRequestId,
					0,
					3_000,
					"QKPHONE001",
					254799999999,
				),
			);
			await deliverStk(
				stkBody(
					maskedStk.checkoutRequestId,
					0,
					3_000,
					"QKPHONE002",
					"254708***678",
				),
			);

			expect((await intentRow(otherStk.id)).status).toBe("PROCESSING");
			expect((await intentRow(maskedStk.id)).status).toBe("SUCCEEDED");
		});

		test("an STK success confirmed only by the status query settles the payment", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 10_050);
			const stk = await seedStkIntent(customer, invoice.id, 10_050);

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
				testDarajaAdapterFor({
					stkQuery: async () => ({
						ResponseCode: "0",
						ResponseDescription: "The service request has been accepted",
						MerchantRequestID: "mr",
						CheckoutRequestID: stk.checkoutRequestId,
						ResultCode: "0",
						ResultDesc: "The service request is processed successfully.",
					}),
				}),
			);
			expect(await drainCallbacks()).toBe(1);

			expect((await intentRow(stk.id)).status).toBe("SUCCEEDED");
			expect(await invoiceRow(invoice.id)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 10_050,
			});
			expect(await capturedMinor()).toBe(10_100);
		});

		test("the status poll sweep settles a lost STK success and reports a failure like a callback", async () => {
			const customer = await seedCustomer();
			const paid = await seedOpenInvoice(customer.id, 5_000);
			const paidStk = await seedStkIntent(customer, paid.id, 5_000);
			const failed = await seedOpenInvoice(customer.id, 7_000);
			const failedStk = await seedStkIntent(customer, failed.id, 7_000);
			await kit.pool.query(
				"update payment_intents set updated_at = now() - interval '1 hour'",
			);
			vi.spyOn(paymentRegistry, "adapter").mockReturnValue(
				createTestDarajaAdapter({
					stkQuery: async ({ checkout_request_id }) => {
						const ok = checkout_request_id === paidStk.checkoutRequestId;
						return {
							ResponseCode: "0",
							ResponseDescription: "Accepted",
							MerchantRequestID: `mr_${checkout_request_id}`,
							CheckoutRequestID: checkout_request_id,
							ResultCode: ok ? "0" : "1032",
							ResultDesc: ok ? "Success" : "Request cancelled by user",
						};
					},
				}),
			);

			const summary = await handlePaymentStatusPoll(
				kit.internalAdapter,
				queues,
				{
					paymentRegistry,
					staleBefore: new Date(),
					limit: 100,
					onError: () => {},
				},
			);
			expect(summary).toMatchObject({ candidates: 2, polled: 2, errored: 0 });
			expect(await drainCallbacks()).toBe(2);

			expect((await intentRow(paidStk.id)).status).toBe("SUCCEEDED");
			expect((await invoiceRow(paid.id)).status).toBe(InvoiceStatus.PAID);
			expect((await intentRow(failedStk.id)).status).toBe(
				"REQUIRES_CONFIRMATION",
			);
			expect(await latestAttemptStatus(failedStk.id)).toBe("FAILED");
			const events = await kit.pool.query<{ type: string }>(
				"select type from events where object_id in ($1, $2)",
				[failedStk.id, failed.id],
			);
			expect(events.rows.map((row) => row.type)).toEqual(
				expect.arrayContaining([
					EventsEnum.PAYMENT_INTENT_FAILED,
					EventsEnum.INVOICE_PAYMENT_FAILED,
				]),
			);
		});

		test("a paybill payment is booked in the ledger like an STK capture", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 10_050);

			await c2bConfirm({
				transId: "QKC2B00001",
				billRef: invoice.number,
				amountMinor: 10_100,
				msisdn: "254711111111",
			});

			const row = await invoiceRow(invoice.id);
			expect(row).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 10_050,
			});
			expect(await capturedMinor()).toBe(10_100);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			const receipt = await kit.pool.query<{
				matched_invoice_id: string;
				payment_intent_id: string;
				transaction_record_id: string;
			}>(
				"select matched_invoice_id, payment_intent_id, transaction_record_id from payment_receipts",
			);
			expect(receipt.rows).toHaveLength(1);
			const links = receipt.rows[0]!;
			expect(links.matched_invoice_id).toBe(invoice.id);
			expect(await intentRow(links.payment_intent_id)).toEqual({
				status: "SUCCEEDED",
				provider_transaction_id: "QKC2B00001",
			});
			const transaction = await kit.pool.query<{ provider_reference: string }>(
				"select provider_reference from transactions where id = $1",
				[links.transaction_record_id],
			);
			expect(transaction.rows[0]?.provider_reference).toBe("QKC2B00001");
			const events = await kit.pool.query<{ type: string }>(
				"select type from events",
			);
			expect(events.rows.map((row) => row.type)).toEqual(
				expect.arrayContaining([
					EventsEnum.PAYMENT_INTENT_CREATED,
					EventsEnum.PAYMENT_INTENT_SUCCEEDED,
					EventsEnum.TRANSACTION_CREATED,
					EventsEnum.INVOICE_PAID,
				]),
			);
		});

		test("a paybill payment that arrived before its invoice opened settles once on redelivery", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 4_000);
			await kit.pool.query(
				"update invoices set status = 'DRAFT' where id = $1",
				[invoice.id],
			);
			const payment = {
				transId: "QKEARLY001",
				billRef: invoice.number,
				amountMinor: 4_000,
				msisdn: "254722222222",
			};

			await c2bConfirm(payment);
			expect(await capturedMinor()).toBe(0);

			await kit.pool.query(
				"update invoices set status = 'OPEN' where id = $1",
				[invoice.id],
			);
			await c2bConfirm(payment);
			await c2bConfirm(payment);

			expect(await invoiceRow(invoice.id)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 4_000,
			});
			const receipts = await kit.pool.query<{ matched_invoice_id: string }>(
				"select matched_invoice_id from payment_receipts",
			);
			expect(receipts.rows).toEqual([{ matched_invoice_id: invoice.id }]);
			expect(await capturedMinor()).toBe(4_000);
		});

		test("a paybill payment while an STK prompt is open keeps both captures: one pays, one is refunded", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 20_000);
			const stk = await seedStkIntent(customer, invoice.id, 20_000);

			await c2bConfirm({
				transId: "QKC2B00002",
				billRef: invoice.number,
				amountMinor: 20_000,
				msisdn: "254711111112",
			});
			expect((await intentRow(stk.id)).provider_transaction_id).toBe(
				stk.checkoutRequestId,
			);

			await deliverStk(stkBody(stk.checkoutRequestId, 0, 20_000, "QKSTK00002"));

			expect((await intentRow(stk.id)).status).toBe("SUCCEEDED");
			expect(await invoiceRow(invoice.id)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 20_000,
			});
			expect(await refundsFor(stk.id)).toEqual([
				{ amount: 20_000, status: RefundStatus.PROCESSING },
			]);
			expect(await capturedMinor()).toBe(40_000);
		});

		test("a second approved prompt on a paid intent records its charge once and refunds it in full", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 20_000);
			const stk = await seedStkIntent(customer, invoice.id, 20_000);
			const earlier = `${stk.checkoutRequestId}_earlier`;
			const phone = stkPhone.get(stk.checkoutRequestId) ?? "";
			stkPhone.set(earlier, phone);
			await seedStkPrompt(kit, stk.id, earlier, { superseded: true });

			await deliverStk(stkBody(stk.checkoutRequestId, 0, 20_000, "QKSTK00021"));
			expect((await intentRow(stk.id)).status).toBe("SUCCEEDED");
			expect(await invoiceRow(invoice.id)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 20_000,
			});

			const paymentTransactions = async (intentId: string) => {
				const { rows } = await kit.pool.query<{
					amount: number;
					provider_reference: string | null;
				}>(
					`select amount::int, provider_reference from transactions
					  where payment_intent_id = $1 and type = 'PAYMENT' order by created_at`,
					[intentId],
				);
				return rows;
			};
			const duplicateIntents = async () => {
				const { rows } = await kit.pool.query<{
					id: string;
					status: string;
					amount: number;
					invoice_id: string | null;
					provider_transaction_id: string | null;
				}>(
					`select pi.id, pi.status, pi.amount::int, pi.invoice_id, a.provider_reference as provider_transaction_id
					   from payment_intents pi
					   left join payment_attempts a on a.id = pi.latest_attempt_id
					  where pi.metadata->>'duplicate_of' in ($1, 'pi_' || $1)`,
					[stk.id],
				);
				return rows;
			};
			const refundsWithReason = async (intentId: string) => {
				const { rows } = await kit.pool.query<{
					amount: number;
					status: string;
					reason: string | null;
				}>(
					"select amount::int, status, reason from refunds where payment_intent_id = $1",
					[intentId],
				);
				return rows;
			};
			const earlierAttempt = async () => {
				const { rows } = await kit.pool.query<{ status: string }>(
					"select status from payment_attempts where payment_intent_id = $1 and provider_reference = $2",
					[stk.id, earlier],
				);
				return rows.map((row) => row.status);
			};

			const capturedBefore = await capturedMinor();
			await deliverStk(stkBody(earlier, 0, 20_000, "QKSTK00022"));
			await deliverStk(stkBody(earlier, 0, 20_000, "QKSTK00022"));

			expect((await intentRow(stk.id)).status).toBe("SUCCEEDED");
			expect(await invoiceRow(invoice.id)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 20_000,
			});
			expect(await paymentTransactions(stk.id)).toHaveLength(1);
			expect(await refundsFor(stk.id)).toEqual([]);
			const duplicates = await duplicateIntents();
			expect(duplicates.map(({ id: _id, ...duplicate }) => duplicate)).toEqual([
				{
					status: "SUCCEEDED",
					amount: 20_000,
					invoice_id: null,
					provider_transaction_id: "QKSTK00022",
				},
			]);
			const duplicateId = duplicates[0]!.id;
			expect(await paymentTransactions(duplicateId)).toEqual([
				{ amount: 20_000, provider_reference: "QKSTK00022" },
			]);
			expect(await refundsWithReason(duplicateId)).toEqual([
				{
					amount: 20_000,
					status: RefundStatus.PROCESSING,
					reason: "DUPLICATE",
				},
			]);
			expect((await capturedMinor()) - capturedBefore).toBe(20_000);
			expect(await earlierAttempt()).toEqual(["SUCCEEDED_LATE"]);
			const { rows: duplicateAttempts } = await kit.pool.query<{
				flow: string;
				status: string;
				provider_reference: string | null;
			}>(
				"select flow, status, provider_reference from payment_attempts where payment_intent_id = $1",
				[duplicateId],
			);
			expect(duplicateAttempts).toEqual([
				{
					flow: "UNSOLICITED",
					status: "SUCCEEDED",
					provider_reference: "QKSTK00022",
				},
			]);
		});

		test("a prompt sent after a late success paid the intent is named on its own attempt and its charge is refunded as a duplicate", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 20_000);
			const stk = await seedStkIntent(customer, invoice.id, 20_000);
			const first = stk.checkoutRequestId;
			const second = `${first}_second`;
			stkPhone.set(second, stkPhone.get(first) ?? "");

			await deliverStk(stkBody(first, 1032, 20_000, ""));
			expect((await intentRow(stk.id)).status).toBe("REQUIRES_CONFIRMATION");
			expect(await latestAttemptStatus(stk.id)).toBe("FAILED");
			const confirmed = await kit.internalAdapter.confirmPaymentIntent(stk.id);
			expect(confirmed?.status).toBe(PaymentIntentStatus.PROCESSING);
			const round = currentPromptRound(
				await readAttemptRound(kit.internalAdapter, stk.id),
			);

			await handlePaymentInitiation(
				{
					payment_intent_id: stk.id,
					provider: "DARAJA",
					provider_account_id: "default",
					amount: 20_000,
					currency: Currency.KES,
					initiation_attempt: round,
				},
				context,
				kit.internalAdapter,
				queues,
				createPassThroughBreakers(),
				// SAFETY: the initiation job calls only stkPush on this client.
				testDarajaAdapterFor({
					stkPush: async () => {
						await deliverStk(stkBody(first, 0, 20_000, "QKSTK00061"));
						return {
							MerchantRequestID: `mr_${second}`,
							CheckoutRequestID: second,
							ResponseCode: "0",
							ResponseDescription: "Accepted",
							CustomerMessage: "Accepted",
						};
					},
				} as never),
			);

			const paid = await kit.internalAdapter.findPaymentIntentById(stk.id);
			const paidAttempt = (
				await kit.internalAdapter.findLatestPaymentAttempts([stk.id])
			).get(addPrefix("payment_intents", stk.id));
			expect({
				status: paid?.status,
				reference: paidAttempt?.provider_reference ?? null,
				metadata: paidAttempt?.raw ?? null,
				lastError: paid?.latest_attempt?.last_error?.code,
			}).toMatchObject({
				status: PaymentIntentStatus.SUCCEEDED,
				reference: first,
				metadata: { merchant_request_id: `mr_${first}` },
				lastError: "transaction_cancelled",
			});
			const { rows: attempts } = await kit.pool.query<{
				status: string;
				provider_reference: string | null;
			}>(
				`select status, provider_reference from payment_attempts
				  where payment_intent_id = $1 order by created_at`,
				[stk.id],
			);
			expect(attempts).toEqual([
				{ status: "SUCCEEDED_LATE", provider_reference: first },
				{ status: "SUPERSEDED", provider_reference: second },
			]);

			await deliverStk(stkBody(second, 0, 20_000, "QKSTK00062"));
			await deliverStk(stkBody(second, 0, 20_000, "QKSTK00062"));

			expect(await intentRow(stk.id)).toMatchObject({
				status: "SUCCEEDED",
				provider_transaction_id: first,
			});
			const { rows: refunds } = await kit.pool.query<{
				amount: number;
				reason: string | null;
			}>(
				`select r.amount::int, r.reason from refunds r
				   join payment_intents p on p.id = r.payment_intent_id
				  where p.metadata->>'duplicate_of' in ($1, 'pi_' || $1)`,
				[stk.id],
			);
			expect(refunds).toEqual([{ amount: 20_000, reason: "DUPLICATE" }]);
		});

		test("a paid earlier prompt followed by the latest prompt's success records the second charge and refunds it", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 20_000);
			const stk = await seedStkIntent(customer, invoice.id, 20_000);
			const earlier = `${stk.checkoutRequestId}_earlier`;
			const phone = stkPhone.get(stk.checkoutRequestId) ?? "";
			stkPhone.set(earlier, phone);
			await seedStkPrompt(kit, stk.id, earlier, { superseded: true });

			await deliverStk(stkBody(earlier, 0, 20_000, "QKSTK00031"));
			expect(await intentRow(stk.id)).toMatchObject({
				status: "SUCCEEDED",
				provider_transaction_id: earlier,
			});

			const capturedBefore = await capturedMinor();
			await deliverStk(stkBody(stk.checkoutRequestId, 0, 20_000, "QKSTK00032"));
			await deliverStk(stkBody(stk.checkoutRequestId, 0, 20_000, "QKSTK00032"));

			expect(await invoiceRow(invoice.id)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 20_000,
			});
			expect(await refundsFor(stk.id)).toEqual([]);
			const { rows: duplicates } = await kit.pool.query<{
				id: string;
				status: string;
				amount: number;
				provider_transaction_id: string | null;
			}>(
				`select pi.id, pi.status, pi.amount::int, a.provider_reference as provider_transaction_id from payment_intents pi
				  left join payment_attempts a on a.id = pi.latest_attempt_id
				  where pi.metadata->>'duplicate_of' in ($1, 'pi_' || $1)`,
				[stk.id],
			);
			expect(duplicates.map(({ id: _id, ...duplicate }) => duplicate)).toEqual([
				{
					status: "SUCCEEDED",
					amount: 20_000,
					provider_transaction_id: "QKSTK00032",
				},
			]);
			const { rows: refunds } = await kit.pool.query<{
				amount: number;
				reason: string | null;
			}>(
				"select amount::int, reason from refunds where payment_intent_id = $1",
				[duplicates[0]!.id],
			);
			expect(refunds).toEqual([{ amount: 20_000, reason: "DUPLICATE" }]);
			expect((await capturedMinor()) - capturedBefore).toBe(20_000);
		});

		test.each([
			"before the paid prompt's callback",
			"after the paid prompt's callback",
		])(
			"a second prompt's receipt pulled %s is refunded as a duplicate; the paid intent keeps its own receipt",
			async (pullAt) => {
				const customer = await seedCustomer();
				const invoice = await seedOpenInvoice(customer.id, 20_000);
				const stk = await seedStkIntent(customer, invoice.id, 20_000);
				const earlier = `${stk.checkoutRequestId}_earlier`;
				const phone = stkPhone.get(stk.checkoutRequestId) ?? "";
				stkPhone.set(earlier, phone);
				await seedStkPrompt(kit, stk.id, earlier, { superseded: true });
				const billRef = stkAccountReference({ id: stk.id });

				const capturedBefore = await capturedMinor();
				const pullSecondReceipt = () =>
					recordPulled({
						transId: "QKSTK00042",
						billRef,
						amountMinor: 20_000,
						msisdn: phone,
					});

				if (pullAt === "before the paid prompt's callback") {
					await pullSecondReceipt();
				}
				await deliverStk(
					stkBody(stk.checkoutRequestId, 0, 20_000, "QKSTK00041"),
				);
				if (pullAt === "after the paid prompt's callback") {
					await pullSecondReceipt();
				}
				expect(await receiptHolder("QKSTK00042")).toBeNull();

				await deliverStk(stkBody(earlier, 0, 20_000, "QKSTK00042"));
				await deliverStk(stkBody(earlier, 0, 20_000, "QKSTK00042"));
				await recordPulled({
					transId: "QKSTK00042",
					billRef,
					amountMinor: 20_000,
					msisdn: phone,
				});
				await recordPulled({
					transId: "QKSTK00041",
					billRef,
					amountMinor: 20_000,
					msisdn: phone,
				});

				const { rows: duplicates } = await kit.pool.query<{
					id: string;
					status: string;
					amount: number;
					provider_transaction_id: string | null;
				}>(
					`select pi.id, pi.status, pi.amount::int, a.provider_reference as provider_transaction_id from payment_intents pi
				  left join payment_attempts a on a.id = pi.latest_attempt_id
				  where pi.metadata->>'duplicate_of' in ($1, 'pi_' || $1)`,
					[stk.id],
				);
				expect(
					duplicates.map(({ id: _id, ...duplicate }) => duplicate),
				).toEqual([
					{
						status: "SUCCEEDED",
						amount: 20_000,
						provider_transaction_id: "QKSTK00042",
					},
				]);
				const duplicateId = duplicates[0]!.id;
				const { rows: refunds } = await kit.pool.query<{
					amount: number;
					reason: string | null;
				}>(
					"select amount::int, reason from refunds where payment_intent_id = $1",
					[duplicateId],
				);
				expect(refunds).toEqual([{ amount: 20_000, reason: "DUPLICATE" }]);
				expect(await refundsFor(stk.id)).toEqual([]);
				expect(await receiptHolder("QKSTK00042")).toBe(duplicateId);
				expect(await receiptHolder("QKSTK00041")).toBe(stk.id);
				expect(
					stkReceiptNumber(
						(await kit.internalAdapter.findLatestPaymentAttempts([stk.id])).get(
							addPrefix("payment_intents", stk.id),
						)!,
					),
				).toBe("QKSTK00041");
				expect(await invoiceRow(invoice.id)).toMatchObject({
					status: InvoiceStatus.PAID,
					amount_paid: 20_000,
				});
				expect((await capturedMinor()) - capturedBefore).toBe(40_000);
			},
		);

		const seedPaidIntentWithEarlierPrompt = async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 20_000);
			const stk = await seedStkIntent(customer, invoice.id, 20_000);
			const earlier = `${stk.checkoutRequestId}_earlier`;
			const phone = stkPhone.get(stk.checkoutRequestId) ?? "";
			stkPhone.set(earlier, phone);
			await seedStkPrompt(kit, stk.id, earlier, { superseded: true });
			return { stk, earlier, phone, billRef: stkAccountReference(stk) };
		};

		const duplicateChargeOf = async (intentId: string) => {
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from payment_intents where metadata->>'duplicate_of' in ($1, 'pi_' || $1)",
				[intentId],
			);
			expect(rows).toHaveLength(1);
			return rows[0]!.id;
		};

		const refundAmounts = async (intentId: string) => {
			const { rows } = await kit.pool.query<{
				amount: number;
				status: string;
				reason: string | null;
			}>(
				"select amount::int, status, reason from refunds where payment_intent_id = $1",
				[intentId],
			);
			return rows;
		};

		const receiptEventTypes = async (transId: string) => {
			const { rows } = await kit.pool.query<{ type: string }>(
				`select e.type from events e
				   join payment_receipts r on e.object_id in (r.id::text, 'rcpt_' || r.id::text)
				  where r.provider_transaction_id = $1
				  order by e.created_at`,
				[transId],
			);
			return rows.map((row) => row.type);
		};

		test.each([
			{
				order: "pulled before the duplicate callback",
				pullFirst: true,
				paidReceiptStored: true,
				pulledAgoMs: 0,
				pullOutcome: "unmatched",
				events: [
					"payment_receipt.unmatched",
					"payment_receipt.settled",
					"payment_receipt.linked",
				],
			},
			{
				order:
					"pulled after the duplicate callback, before the paid intent stores its receipt",
				pullFirst: false,
				paidReceiptStored: false,
				pulledAgoMs: 0,
				pullOutcome: "recovered",
				events: ["payment_receipt.settled"],
			},
			{
				order:
					"pulled after a duplicate callback booked 5 minutes after the payment",
				pullFirst: false,
				paidReceiptStored: true,
				pulledAgoMs: 5 * 60_000,
				pullOutcome: "recovered",
				events: ["payment_receipt.settled"],
			},
		])(
			"a duplicate charge's receipt $order is linked to the duplicate charge",
			async ({
				pullFirst,
				paidReceiptStored,
				pulledAgoMs,
				pullOutcome,
				events,
			}) => {
				const { stk, earlier, phone, billRef } =
					await seedPaidIntentWithEarlierPrompt();
				const paidCallback = stkBody(
					stk.checkoutRequestId,
					0,
					20_000,
					"QKSTK00051",
				);
				if (paidReceiptStored) {
					await deliverStkWithConfirmedReceipt(paidCallback);
				} else {
					await deliverStk(paidCallback);
				}
				expect(
					stkReceiptNumber(
						(await kit.internalAdapter.findLatestPaymentAttempts([stk.id])).get(
							addPrefix("payment_intents", stk.id),
						)!,
					),
				).toBe(paidReceiptStored ? "QKSTK00051" : null);
				const capturedBefore = await capturedMinor();
				const pull = () =>
					recordPulled({
						transId: "QKSTK00052",
						billRef,
						amountMinor: 20_000,
						msisdn: phone,
						atMs: Date.now() - pulledAgoMs,
					});

				let outcome: string | null = null;
				if (pullFirst) outcome = await pull();
				await deliverStk(stkBody(earlier, 0, 20_000, "QKSTK00052"));
				if (!pullFirst) outcome = await pull();
				expect(outcome).toBe(pullOutcome);
				expect(await pull()).toBe("duplicate");

				const duplicateId = await duplicateChargeOf(stk.id);
				expect(await receiptHolder("QKSTK00052")).toBe(duplicateId);
				expect(await receiptEventTypes("QKSTK00052")).toEqual(events);
				expect(await refundAmounts(duplicateId)).toEqual([
					{
						amount: 20_000,
						status: RefundStatus.PROCESSING,
						reason: "DUPLICATE",
					},
				]);
				expect(await refundsFor(stk.id)).toEqual([]);
				expect((await capturedMinor()) - capturedBefore).toBe(20_000);
			},
		);

		test("a duplicate-charge callback retried after its transaction committed queues the duplicate's refund once", async () => {
			const { stk, earlier } = await seedPaidIntentWithEarlierPrompt();
			await deliverStk(stkBody(stk.checkoutRequestId, 0, 20_000, "QKSTK00061"));
			const capturedBefore = await capturedMinor();

			darajaStkOutcome.set(earlier, "0");
			await processStkCallback(
				context,
				stkBody(earlier, 0, 20_000, "QKSTK00062"),
			);
			const [pending] = await pendingCallbacks();
			await pending!.job.remove();
			const { id: providerCallbackId } =
				await kit.internalAdapter.createProviderCallback({
					provider: "DARAJA",
					currency: "KES",
					route: "/providers/daraja/callback",
					kind: "stk",
					source_ip: "196.201.214.200",
					headers: {},
					token_present: true,
					body: stkBody(earlier, 0, 20_000, "QKSTK00062"),
					body_bytes: 256,
					body_sha256: null,
					body_truncated: false,
					payment_intent_id: stk.id,
				});
			const job = {
				...pending!.data,
				provider_callback_id: providerCallbackId,
			};
			vi.spyOn(kit.internalAdapter, "updateProviderCallback").mockRejectedValue(
				new Error("connection terminated"),
			);
			vi.spyOn(queues.payment, "add").mockRejectedValue(
				new Error("Redis is unavailable"),
			);
			await expect(runCallbackJob(job)).rejects.toThrow("Redis is unavailable");
			vi.restoreAllMocks();
			const duplicateId = await duplicateChargeOf(stk.id);
			const callbackOutcome = async () => {
				const { rows } = await kit.pool.query<{
					outcome: string;
					outcome_code: string | null;
					payment_intent_id: string | null;
				}>(
					"select outcome, outcome_code, payment_intent_id from provider_callbacks where id = $1",
					[stripPrefix(providerCallbackId)],
				);
				return rows;
			};
			expect((await callbackOutcome()).map((row) => row.outcome)).toEqual([
				"received",
			]);

			await runCallbackJob(job);
			await runCallbackJob(job);

			expect(await callbackOutcome()).toEqual([
				{
					outcome: "processed",
					outcome_code: "duplicate_charge_refunded",
					payment_intent_id: duplicateId,
				},
			]);
			const { rows: refunds } = await kit.pool.query<{
				id: string;
				amount: number;
				status: string;
			}>(
				"select id, amount::int, status from refunds where payment_intent_id = $1",
				[duplicateId],
			);
			expect(refunds.map(({ id: _id, ...refund }) => refund)).toEqual([
				{ amount: 20_000, status: RefundStatus.PROCESSING },
			]);
			expect(await queuedRefundSends()).toEqual([refunds[0]!.id]);
			expect(await refundsFor(stk.id)).toEqual([]);
			expect((await capturedMinor()) - capturedBefore).toBe(20_000);
		});

		test("a duplicate-charge callback retried after its transaction committed leaves an unconfirmed receipt unlinked", async () => {
			const { stk, earlier } = await seedPaidIntentWithEarlierPrompt();
			await deliverStk(stkBody(stk.checkoutRequestId, 0, 20_000, "QKSTK00071"));
			darajaStkOutcome.set(earlier, "0");
			await processStkCallback(
				context,
				stkBody(earlier, 0, 20_000, "QKSTK00072"),
			);
			const [pending] = await pendingCallbacks();
			await pending!.job.remove();
			vi.spyOn(queues.payment, "add").mockRejectedValue(
				new Error("Redis is unavailable"),
			);
			await expect(runCallbackJob(pending!.data)).rejects.toThrow(
				"Redis is unavailable",
			);
			vi.restoreAllMocks();
			expect(await duplicateChargeOf(stk.id)).toBeTruthy();
			await kit.internalAdapter.createPaymentReceipt({
				currency: "KES",
				provider: "DARAJA",
				provider_transaction_id: "QKSTK00072",
				payment_reference: stkAccountReference({ id: stk.id }),
				amount: 20_000,
				provider_transaction_time: "20261120090000",
				occurred_at: Math.floor(Date.now() / 1000),
				account: "174379",
				payer_phone_number: "254708374149",
				payer_is_masked: false,
				raw: { verification: { reason: "pending" } },
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "20000",
			});

			await runCallbackJob(pending!.data);

			expect(await receiptHolder("QKSTK00072")).toBeNull();
		});

		test("a refund of the paid intent never reverses a second prompt's pulled receipt; it waits for its own", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 20_000);
			const stk = await seedStkIntent(customer, invoice.id, 20_000);
			const earlier = `${stk.checkoutRequestId}_earlier`;
			const phone = stkPhone.get(stk.checkoutRequestId) ?? "";
			stkPhone.set(earlier, phone);
			await seedStkPrompt(kit, stk.id, earlier, { superseded: true });
			const billRef = stkAccountReference({ id: stk.id });

			await deliverStk(stkBody(stk.checkoutRequestId, 0, 20_000, "QKSTK00051"));
			await recordPulled({
				transId: "QKSTK00052",
				billRef,
				amountMinor: 20_000,
				msisdn: phone,
			});
			const refundId = await startRefund(stk.id, customer.id, 20_000);
			const reverse = stubReverse();
			await initiateRefund(refundId);

			expect(reverse).not.toHaveBeenCalled();
			expect(await receiptHolder("QKSTK00052")).toBeNull();
			expect(
				(await refundRow(refundId)).provider_metadata?.awaiting_receipt,
			).toBe(true);

			await deliverStk(stkBody(earlier, 0, 20_000, "QKSTK00052"));
			const { rows: duplicates } = await kit.pool.query<{ id: string }>(
				"select id from payment_intents where metadata->>'duplicate_of' in ($1, 'pi_' || $1)",
				[stk.id],
			);
			expect(duplicates).toHaveLength(1);
			const duplicateId = duplicates[0]!.id;
			expect(await receiptHolder("QKSTK00052")).toBe(duplicateId);
			const { rows: duplicateRefunds } = await kit.pool.query<{
				id: string;
				amount: number;
				reason: string | null;
			}>(
				"select id, amount::int, reason from refunds where payment_intent_id = $1",
				[duplicateId],
			);
			expect(duplicateRefunds.map(({ id: _id, ...refund }) => refund)).toEqual([
				{ amount: 20_000, reason: "DUPLICATE" },
			]);
			await initiateRefund(duplicateRefunds[0]!.id);

			await recordPulled({
				transId: "QKSTK00051",
				billRef,
				amountMinor: 20_000,
				msisdn: phone,
			});
			await initiateRefund(refundId);

			expect(reverse.mock.calls.map(([input]) => input.transaction_id)).toEqual(
				["QKSTK00052", "QKSTK00051"],
			);
			expect(await receiptHolder("QKSTK00051")).toBe(stk.id);
			expect((await refundRow(refundId)).provider_reference).toBe(
				"oc_QKSTK00051",
			);
		});

		const seedTwoPromptIntent = async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 20_000);
			const stk = await seedStkIntent(customer, invoice.id, 20_000);
			const earlier = `${stk.checkoutRequestId}_earlier`;
			const phone = stkPhone.get(stk.checkoutRequestId) ?? "";
			stkPhone.set(earlier, phone);
			await seedStkPrompt(kit, stk.id, earlier, { superseded: true });
			return {
				invoice,
				stk,
				earlier,
				phone,
				billRef: stkAccountReference({ id: stk.id }),
			};
		};

		const promptChecks = async () => {
			const checks: {
				job: Job<PaymentJobData>;
				data: AttemptCheckJobData;
			}[] = [];
			for (const job of await queues.payment.getJobs([
				"waiting",
				"delayed",
				"prioritized",
			])) {
				if (job?.data.type === "attempt_check") {
					checks.push({ job, data: job.data.data });
				}
			}
			return checks;
		};

		const runCheck = async (data: AttemptCheckJobData) =>
			(
				await handleAttemptCheck(data, {
					context,
					adapter: kit.adapter,
					internalAdapter: kit.internalAdapter,
					queues,
					apiVersion: DEFAULT_VERSION,
					checkLatePrompt: lateStkPromptChecker(
						context,
						kit.internalAdapter,
						kit.adapter,
						DEFAULT_VERSION,
						{ breakers, darajaAdapterFor: stkQueryClient },
					),
				})
			).status;

		const runQueuedCheck = async () => {
			const checks = await promptChecks();
			expect(checks).toHaveLength(1);
			const { job, data } = checks[0]!;
			await job.remove();
			return { outcome: await runCheck(data), data };
		};

		const withPull = async <T>(run: () => Promise<T>) => {
			const env = readProviderEnvironment();
			const uninstall = installDarajaSettings(env, {
				ok: true,
				settings: {
					...requireDarajaSettings(),
					pull: { nominatedNumber: "254708374149", lookbackHours: 2 },
				},
			});
			try {
				return await run();
			} finally {
				uninstall();
			}
		};

		const duplicateCharges = async (intentId: string) => {
			const { rows } = await kit.pool.query<{
				id: string;
				status: string;
				amount: number;
				provider_transaction_id: string | null;
			}>(
				`select pi.id, pi.status, pi.amount::int, a.provider_reference as provider_transaction_id from payment_intents pi
				  left join payment_attempts a on a.id = pi.latest_attempt_id
				  where pi.metadata->>'duplicate_of' in ($1, 'pi_' || $1)`,
				[intentId],
			);
			return rows;
		};

		const refundReasons = async (intentId: string) => {
			const { rows } = await kit.pool.query<{
				amount: number;
				reason: string | null;
			}>(
				"select amount::int, reason from refunds where payment_intent_id = $1",
				[intentId],
			);
			return rows;
		};

		const promptAttempt = async (intentId: string, reference: string) => {
			const { rows } = await kit.pool.query<{
				id: string;
				status: string;
				last_error: { provider_code: string | null } | null;
				checked_at: Date | null;
				expires_at: Date;
			}>(
				`select id, status, last_error, checked_at, expires_at from payment_attempts
				  where payment_intent_id = $1 and provider_reference = $2`,
				[intentId, reference],
			);
			return rows[0]!;
		};

		const recheckOf = async (intentId: string, reference: string) =>
			expect.objectContaining({
				attempt_id: addPrefix(
					"payment_attempts",
					(await promptAttempt(intentId, reference)).id,
				),
				attempt: 1,
			});

		test.each(["before the first check", "after the first check"])(
			"a second approved prompt whose callback never arrives is booked from its receipt pulled %s and refunded in full",
			async (pullAt) => {
				const { invoice, stk, earlier, phone, billRef } =
					await seedTwoPromptIntent();
				await deliverStk(
					stkBody(stk.checkoutRequestId, 0, 20_000, "QKSTK00061"),
				);
				const capturedBefore = await capturedMinor();

				const prompt = await promptAttempt(stk.id, earlier);
				const [scheduled] = await promptChecks();
				expect(scheduled?.data).toMatchObject({
					attempt_id: addPrefix("payment_attempts", prompt.id),
					attempt: 0,
				});
				const runsAt =
					(scheduled?.job.timestamp ?? 0) + (scheduled?.job.opts.delay ?? 0);
				expect(Math.abs(runsAt - prompt.expires_at.getTime())).toBeLessThan(
					5_000,
				);

				darajaStkOutcome.set(earlier, "0");
				const pullSecondReceipt = () =>
					recordPulled({
						transId: "QKSTK00062",
						billRef,
						amountMinor: 20_000,
						msisdn: phone,
					});
				await withPull(async () => {
					if (pullAt === "before the first check") {
						await pullSecondReceipt();
					} else {
						expect((await runQueuedCheck()).outcome).toBe("rechecking");
						await pullSecondReceipt();
					}
					expect((await runQueuedCheck()).outcome).toBe("booked");
				});

				const duplicates = await duplicateCharges(stk.id);
				expect(
					duplicates.map(({ id: _id, ...duplicate }) => duplicate),
				).toEqual([
					{
						status: "SUCCEEDED",
						amount: 20_000,
						provider_transaction_id: "QKSTK00062",
					},
				]);
				const duplicateId = duplicates[0]!.id;
				expect(await refundReasons(duplicateId)).toEqual([
					{ amount: 20_000, reason: "DUPLICATE" },
				]);
				expect(await refundsFor(stk.id)).toEqual([]);
				expect(await receiptHolder("QKSTK00062")).toBe(duplicateId);
				expect((await promptAttempt(stk.id, earlier)).status).toBe(
					"SUCCEEDED_LATE",
				);
				expect(await invoiceRow(invoice.id)).toMatchObject({
					status: InvoiceStatus.PAID,
					amount_paid: 20_000,
				});
				expect((await capturedMinor()) - capturedBefore).toBe(20_000);
				expect(await promptChecks()).toEqual([]);

				const { rows: duplicateIntent } = await kit.pool.query<{
					kind: string | null;
				}>(
					"select metadata->>'kind' as kind from payment_intents where id = $1",
					[stripPrefix(duplicateId)],
				);
				expect(duplicateIntent).toEqual([
					{ kind: BALANCE_FUNDING_INTENT_KIND },
				]);
				const { rows: autoRefunds } = await kit.pool.query<{
					id: string;
					idempotency_key: string | null;
				}>(
					"select id, idempotency_key from refunds where payment_intent_id = $1",
					[stripPrefix(duplicateId)],
				);
				expect(autoRefunds.map((refund) => refund.idempotency_key)).toEqual([
					"auto_refund_QKSTK00062",
				]);
				const autoRefundId = autoRefunds[0]!.id;
				expect(await queuedRefundSends()).toEqual([autoRefundId]);
				const reverse = stubReverse();
				await sendRefund(autoRefundId, reverse);
				await sendRefund(autoRefundId, reverse);
				expect(
					reverse.mock.calls.map(([input]) => input.transaction_id),
				).toEqual(["QKSTK00062"]);
				expect((await refundRow(autoRefundId)).provider_reference).toBe(
					"oc_QKSTK00062",
				);
			},
		);

		test("a second prompt Daraja reports as cancelled books nothing, even with a fitting pulled receipt", async () => {
			const { stk, earlier, phone, billRef } = await seedTwoPromptIntent();
			await deliverStk(stkBody(stk.checkoutRequestId, 0, 20_000, "QKSTK00071"));
			darajaStkOutcome.set(earlier, "1032");
			await recordPulled({
				transId: "QKSTK00072",
				billRef,
				amountMinor: 20_000,
				msisdn: phone,
			});
			const capturedBefore = await capturedMinor();

			expect((await withPull(runQueuedCheck)).outcome).toBe("unpaid");

			expect(await duplicateCharges(stk.id)).toEqual([]);
			expect(await receiptHolder("QKSTK00072")).toBeNull();
			const prompt = await promptAttempt(stk.id, earlier);
			expect(prompt.status).toBe("SUPERSEDED");
			expect(prompt.last_error?.provider_code).toBe("1032");
			expect(prompt.checked_at).not.toBeNull();
			expect(await promptChecks()).toEqual([]);
			expect(await capturedMinor()).toBe(capturedBefore);
		});

		test("a second paid prompt with two fitting pulled receipts books neither and checks again after the next pull", async () => {
			const { stk, earlier, phone, billRef } = await seedTwoPromptIntent();
			await deliverStk(stkBody(stk.checkoutRequestId, 0, 20_000, "QKSTK00081"));
			darajaStkOutcome.set(earlier, "0");
			for (const transId of ["QKSTK00082", "QKSTK00083"]) {
				await recordPulled({
					transId,
					billRef,
					amountMinor: 20_000,
					msisdn: phone,
				});
			}
			const capturedBefore = await capturedMinor();

			expect((await withPull(runQueuedCheck)).outcome).toBe("rechecking");

			expect(await duplicateCharges(stk.id)).toEqual([]);
			expect(await receiptHolder("QKSTK00082")).toBeNull();
			expect(await receiptHolder("QKSTK00083")).toBeNull();
			expect((await promptAttempt(stk.id, earlier)).status).toBe("SUPERSEDED");
			const recheck = await promptChecks();
			expect(recheck.map(({ data }) => data)).toEqual([
				await recheckOf(stk.id, earlier),
			]);
			expect(await capturedMinor()).toBe(capturedBefore);
		});

		test("with the winner settled by status query, a late callback with the other receipt books the second charge once", async () => {
			const { stk, earlier, phone, billRef } = await seedTwoPromptIntent();
			await recordPulled({
				transId: "QKSTK00102",
				billRef,
				amountMinor: 20_000,
				msisdn: phone,
			});
			await settleByStatusQuery(stk);
			darajaStkOutcome.set(earlier, "0");

			expect((await withPull(runQueuedCheck)).outcome).toBe("rechecking");
			expect(await duplicateCharges(stk.id)).toEqual([]);

			await deliverStk(stkBody(earlier, 0, 20_000, "QKSTK00101"));
			expect((await withPull(runQueuedCheck)).outcome).toBe("closed");

			const duplicates = await duplicateCharges(stk.id);
			expect(duplicates.map(({ id: _id, ...duplicate }) => duplicate)).toEqual([
				{
					status: "SUCCEEDED",
					amount: 20_000,
					provider_transaction_id: "QKSTK00101",
				},
			]);
			expect(await refundReasons(duplicates[0]!.id)).toEqual([
				{ amount: 20_000, reason: "DUPLICATE" },
			]);
			expect(await receiptHolder("QKSTK00102")).not.toBe(duplicates[0]!.id);
			expect(await refundsFor(stk.id)).toEqual([]);
			expect(await promptChecks()).toEqual([]);
		});

		test("with both callbacks lost and both receipts stored before the status query settles, the second charge is refunded after the next pull", async () => {
			const { invoice, stk, earlier, phone, billRef } =
				await seedTwoPromptIntent();
			const pull = (transId: string) =>
				recordPulled({ transId, billRef, amountMinor: 20_000, msisdn: phone });
			await pull("QKSTK00111");
			await pull("QKSTK00112");
			await settleByStatusQuery(stk);
			darajaStkOutcome.set(earlier, "0");
			const capturedBefore = await capturedMinor();

			await withPull(async () => {
				expect((await runQueuedCheck()).outcome).toBe("rechecking");
				await pull("QKSTK00112");
				await pull("QKSTK00111");
				expect((await runQueuedCheck()).outcome).toBe("booked");
			});

			const duplicates = await duplicateCharges(stk.id);
			expect(duplicates).toHaveLength(1);
			const duplicateId = duplicates[0]!.id;
			expect(
				[
					await receiptHolder("QKSTK00111"),
					await receiptHolder("QKSTK00112"),
				].sort(),
			).toEqual([stk.id, duplicateId].sort());
			expect(await refundReasons(duplicateId)).toEqual([
				{ amount: 20_000, reason: "DUPLICATE" },
			]);
			expect(await refundsFor(stk.id)).toEqual([]);
			expect(await invoiceRow(invoice.id)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 20_000,
			});
			expect((await capturedMinor()) - capturedBefore).toBe(20_000);
			expect(await promptChecks()).toEqual([]);
		});

		test("a check that loses its receipt to another claim checks again instead of stopping", async () => {
			const { stk, earlier, phone, billRef } = await seedTwoPromptIntent();
			await deliverStk(stkBody(stk.checkoutRequestId, 0, 20_000, "QKSTK00121"));
			darajaStkOutcome.set(earlier, "0");
			await recordPulled({
				transId: "QKSTK00122",
				billRef,
				amountMinor: 20_000,
				msisdn: phone,
			});
			const lockReceipt =
				kit.internalAdapter.lockPaymentReceiptByProviderTransactionId.bind(
					kit.internalAdapter,
				);
			vi.spyOn(
				kit.internalAdapter,
				"lockPaymentReceiptByProviderTransactionId",
			).mockImplementationOnce(async (provider, network, transactionId) => {
				const receipt =
					await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
						provider,
						network,
						transactionId,
					);
				await kit.internalAdapter.claimPaymentReceipt(receipt!.id, stk.id);
				return lockReceipt(provider, network, transactionId);
			});

			expect((await withPull(runQueuedCheck)).outcome).toBe("rechecking");

			expect(await duplicateCharges(stk.id)).toEqual([]);
			expect((await promptChecks()).map(({ data }) => data)).toEqual([
				await recheckOf(stk.id, earlier),
			]);
		});

		test("a paid second prompt whose receipt lands after 40 minutes of checks, with a non-final answer in between, is still booked", async () => {
			const { stk, earlier, phone, billRef } = await seedTwoPromptIntent();
			await deliverStk(stkBody(stk.checkoutRequestId, 0, 20_000, "QKSTK00131"));
			darajaStkOutcome.set(earlier, "0");

			await withPull(async () => {
				for (let check = 0; check < 4; check++) {
					expect((await runQueuedCheck()).outcome).toBe("rechecking");
				}
				darajaStkOutcome.set(earlier, "4999");
				const nonFinal = await runQueuedCheck();
				expect(nonFinal).toMatchObject({
					outcome: "rechecking",
					data: { attempt: 4 },
				});
				darajaStkOutcome.set(earlier, "0");
				await recordPulled({
					transId: "QKSTK00132",
					billRef,
					amountMinor: 20_000,
					msisdn: phone,
				});
				expect((await runQueuedCheck()).outcome).toBe("booked");
			});

			const duplicates = await duplicateCharges(stk.id);
			expect(duplicates).toHaveLength(1);
			expect(await receiptHolder("QKSTK00132")).toBe(duplicates[0]!.id);
			expect((await promptAttempt(stk.id, earlier)).status).toBe(
				"SUCCEEDED_LATE",
			);
			expect(await promptChecks()).toEqual([]);
		});

		test("a second prompt's callback that arrives after its pulled receipt was booked books nothing more", async () => {
			const { invoice, stk, earlier, phone, billRef } =
				await seedTwoPromptIntent();
			await deliverStk(stkBody(stk.checkoutRequestId, 0, 20_000, "QKSTK00091"));
			darajaStkOutcome.set(earlier, "0");
			await recordPulled({
				transId: "QKSTK00092",
				billRef,
				amountMinor: 20_000,
				msisdn: phone,
			});
			const { outcome, data } = await withPull(runQueuedCheck);
			expect(outcome).toBe("booked");
			const capturedAfterBooking = await capturedMinor();

			await deliverStk(stkBody(earlier, 0, 20_000, "QKSTK00092"));
			await deliverStk(stkBody(earlier, 0, 20_000, "QKSTK00092"));
			expect(await withPull(() => runCheck(data))).toBe("closed");

			const duplicates = await duplicateCharges(stk.id);
			expect(duplicates).toHaveLength(1);
			expect(await refundReasons(duplicates[0]!.id)).toEqual([
				{ amount: 20_000, reason: "DUPLICATE" },
			]);
			expect(await receiptHolder("QKSTK00092")).toBe(duplicates[0]!.id);
			expect(await capturedMinor()).toBe(capturedAfterBooking);
			const { rows } = await kit.pool.query<{
				reconciliation_required_at: Date | null;
			}>(
				"select reconciliation_required_at from payment_intents where id = $1",
				[stk.id],
			);
			expect(rows[0]?.reconciliation_required_at).toBeNull();
			expect(await refundsFor(stk.id)).toEqual([]);
			expect(await invoiceRow(invoice.id)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 20_000,
			});
			expect(await promptChecks()).toEqual([]);
		});

		test("a paybill payment from another phone while an STK prompt is open is still recorded", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 15_000);
			const stk = await seedStkIntent(customer, invoice.id, 15_000);

			await c2bConfirm({
				transId: "QKC2B00003",
				billRef: invoice.number,
				amountMinor: 15_000,
				msisdn: "254799999999",
			});

			expect(await invoiceRow(invoice.id)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 15_000,
			});
			const { rows } = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from payment_receipts where provider_transaction_id = 'QKC2B00003'",
			);
			expect(rows[0]!.n).toBe(1);

			await deliverStk(stkBody(stk.checkoutRequestId, 1032, 0, ""));
			expect((await intentRow(stk.id)).status).toBe("CANCELED");
			expect(await capturedMinor()).toBe(15_000);
		});

		test("a refund of an STK payment reverses the M-PESA receipt, not the checkout request", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 3_000);
			const stk = await seedStkIntent(customer, invoice.id, 3_000);
			await deliverStkWithConfirmedReceipt(
				stkBody(stk.checkoutRequestId, 0, 3_000, "QKSTK00009"),
			);
			expect((await intentRow(stk.id)).status).toBe("SUCCEEDED");

			const refund = await kit.internalAdapter.createRefund({
				payment_intent_id: stk.id,
				customer_id: customer.id,
				amount: 3_000,
				currency: Currency.KES,
				provider: "DARAJA",
			});
			await kit.internalAdapter.updateRefundStatusIfCurrent(
				refund.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING },
			);
			const reverse = vi.fn(async (_input: ReversalRequest) => ({
				OriginatorConversationID: "oc_1",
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

			expect(reverse).toHaveBeenCalledTimes(1);
			expect(reverse.mock.calls[0]![0].transaction_id).toBe("QKSTK00009");
		});

		test("randomized STK, cancel, sweeper and duplicate interleavings record every captured shilling exactly once", async () => {
			const random = mulberry32(20261011);
			const intents: {
				id: string;
				invoiceId: string;
				checkoutRequestId: string;
				round: string;
				amount: number;
				paid: boolean;
			}[] = [];
			const customer = await seedCustomer();
			for (let i = 0; i < 40; i++) {
				const amount = 100 + Math.floor(random() * 50_000);
				const invoice = await seedOpenInvoice(customer.id, amount);
				const stk = await seedStkIntent(customer, invoice.id, amount);
				intents.push({
					id: stk.id,
					invoiceId: invoice.id,
					checkoutRequestId: stk.checkoutRequestId,
					round: stk.round,
					amount,
					paid: random() < 0.6,
				});
			}
			for (const intent of intents) {
				darajaStkOutcome.set(
					intent.checkoutRequestId,
					intent.paid ? "0" : "1032",
				);
			}

			await Promise.all(
				intents.map(async (intent, index) => {
					const rng = mulberry32(index + 1);
					const truth = intent.paid
						? stkBody(
								intent.checkoutRequestId,
								0,
								quantizeToShillingMinorUnits(intent.amount),
								`QKR${String(index).padStart(7, "0")}`,
							)
						: stkBody(intent.checkoutRequestId, 1032, 0, "");
					const steps: (() => Promise<void>)[] = [];
					const deliveries = 1 + Math.floor(rng() * 4);
					for (let d = 0; d < deliveries; d++) {
						steps.push(async () => {
							await processStkCallback(context, truth);
						});
					}
					if (rng() < 0.5) {
						steps.push(async () => {
							await handlePaymentStatusCheck(
								{
									payment_intent_id: intent.id,
									provider: "DARAJA",
									provider_account_id: "600000",
									provider_transaction_id: intent.checkoutRequestId,
									initiation_attempt: intent.round,
									attempt: 3,
									max_attempts: 3,
								},
								context,
								kit.internalAdapter,
								queues,
								breakers,
								testDarajaAdapterFor({
									stkQuery: async () => ({
										ResponseCode: "0",
										ResponseDescription: "accepted",
										MerchantRequestID: "mr",
										CheckoutRequestID: intent.checkoutRequestId,
										ResultCode: intent.paid ? "0" : "1032",
										ResultDesc: intent.paid ? "Success" : "Cancelled",
									}),
								}),
							);
						});
					}
					if (rng() < 0.3) {
						steps.push(async () => {
							await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
								intent.id,
								[PaymentIntentStatus.PROCESSING],
								{
									status: PaymentIntentStatus.CANCELED,
									canceled_at: new Date(),
								},
							);
						});
					}
					for (let s = steps.length - 1; s > 0; s--) {
						const j = Math.floor(rng() * (s + 1));
						[steps[s], steps[j]] = [steps[j]!, steps[s]!];
					}
					for (const step of steps) await step();
				}),
			);

			await Promise.all(
				(await pendingCallbacks()).flatMap(({ data }) => [
					runCallbackJob(data),
					runCallbackJob(data),
				]),
			);

			const groups = await captureGroupsPerIntent();
			let expectedCaptured = 0;
			for (const intent of intents) {
				const row = await intentRow(intent.id);
				const invoice = await invoiceRow(intent.invoiceId);
				if (intent.paid) {
					expectedCaptured += quantizeToShillingMinorUnits(intent.amount);
					expect(row.status).toBe("SUCCEEDED");
					expect(groups.get(intent.id)).toBe(1);
					expect(invoice).toMatchObject({
						status: InvoiceStatus.PAID,
						amount_paid: intent.amount,
						payment_intent_id: intent.id,
					});
				} else {
					expect(["REQUIRES_CONFIRMATION", "CANCELED"]).toContain(row.status);
					expect(groups.get(intent.id)).toBeUndefined();
					expect(invoice.status).toBe(InvoiceStatus.OPEN);
				}
			}
			expect(await capturedMinor()).toBe(expectedCaptured);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("two different paybill payments racing for one invoice: one pays it, the other is refunded", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 9_000);

			const results = await Promise.allSettled(
				["QKRACE0001", "QKRACE0002"].map((transId, i) =>
					c2bConfirm({
						transId,
						billRef: invoice.number,
						amountMinor: 9_000,
						msisdn: `25471000000${i}`,
					}),
				),
			);
			expect(results.filter((r) => r.status === "rejected")).toEqual([]);

			const intents = await kit.pool.query<{ id: string; status: string }>(
				"select id, status from payment_intents where invoice_id = $1 and status = 'SUCCEEDED'",
				[invoice.id],
			);
			expect(intents.rows).toHaveLength(2);
			const row = await invoiceRow(invoice.id);
			expect(row).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 9_000,
			});
			const loser = intents.rows.find((r) => r.id !== row.payment_intent_id)!;
			expect(await refundsFor(loser.id)).toEqual([
				{ amount: 9_000, status: RefundStatus.PROCESSING },
			]);
			expect(await capturedMinor()).toBe(18_000);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("a second paybill payment for an invoice that is already paid is refunded", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 9_000);

			await c2bConfirm({
				transId: "QKSEQ00001",
				billRef: invoice.number,
				amountMinor: 9_000,
				msisdn: "254710000000",
			});
			const second = await c2bConfirm({
				transId: "QKSEQ00002",
				billRef: invoice.number,
				amountMinor: 9_000,
				msisdn: "254710000001",
			});
			const redelivered = await c2bConfirm({
				transId: "QKSEQ00002",
				billRef: invoice.number,
				amountMinor: 9_000,
				msisdn: "254710000001",
			});

			const { rows: receipts } = await kit.pool.query<{
				provider_transaction_id: string;
				matched_invoice_id: string | null;
				payment_intent_id: string | null;
			}>(
				"select provider_transaction_id, matched_invoice_id, payment_intent_id from payment_receipts order by provider_transaction_id",
			);
			const row = await invoiceRow(invoice.id);
			const loser = receipts.find(
				(receipt) => receipt.provider_transaction_id === "QKSEQ00002",
			)!;
			expect({
				secondMatched: second.matched,
				redeliveredDuplicate: redelivered.duplicate,
				linked: receipts.map((receipt) => [
					receipt.provider_transaction_id,
					receipt.matched_invoice_id !== null,
					receipt.payment_intent_id !== null,
				]),
				invoice: [row.status, row.amount_paid],
				refunds: loser.payment_intent_id
					? await refundsFor(loser.payment_intent_id)
					: [],
				captured: await capturedMinor(),
			}).toEqual({
				secondMatched: true,
				redeliveredDuplicate: true,
				linked: [
					["QKSEQ00001", true, true],
					["QKSEQ00002", true, true],
				],
				invoice: [InvoiceStatus.PAID, 9_000],
				refunds: [{ amount: 9_000, status: RefundStatus.PROCESSING }],
				captured: 18_000,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("50 concurrent redeliveries of one paybill confirmation record it once", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 12_345);

			const results = await Promise.allSettled(
				Array.from({ length: 50 }, () =>
					c2bConfirm({
						transId: "QKC2B00050",
						billRef: invoice.number,
						amountMinor: quantizeToShillingMinorUnits(12_345),
						msisdn: "254712345678",
					}),
				),
			);
			expect(results.filter((r) => r.status === "rejected")).toEqual([]);

			const counts = await kit.pool.query<{
				receipts: number;
				transactions: number;
				succeeded: number;
			}>(
				`select
				   (select count(*)::int from payment_receipts) as receipts,
				   (select count(*)::int from transactions) as transactions,
				   (select count(*)::int from payment_intents where status = 'SUCCEEDED') as succeeded`,
			);
			expect(counts.rows[0]).toEqual({
				receipts: 1,
				transactions: 1,
				succeeded: 1,
			});
			expect(await invoiceRow(invoice.id)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 12_345,
			});
			expect(await capturedMinor()).toBe(12_400);
		}, 60_000);

		test("paybill payments with partial or over amounts are credited to the balance and pay the invoice; unknown accounts stay unmatched receipts", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 10_000);
			const cases = [
				{ transId: "QKBAD00001", billRef: invoice.number, amountMinor: 5_000 },
				{ transId: "QKBAD00002", billRef: invoice.number, amountMinor: 10_100 },
				{
					transId: "QKBAD00003",
					billRef: "NO-SUCH-INVOICE",
					amountMinor: 10_000,
				},
				{ transId: "QKBAD00004", billRef: "", amountMinor: 10_000 },
			];
			for (const c of cases) {
				await c2bConfirm({ ...c, msisdn: "254700000009" });
				await c2bConfirm({ ...c, msisdn: "254700000009" });
			}

			const { rows } = await kit.pool.query<{
				provider_transaction_id: string;
				amount: number;
				matched_invoice_id: string | null;
			}>(
				"select provider_transaction_id, amount, matched_invoice_id from payment_receipts order by provider_transaction_id",
			);
			expect(rows).toEqual([
				{
					provider_transaction_id: "QKBAD00001",
					amount: 5_000,
					matched_invoice_id: invoice.id,
				},
				{
					provider_transaction_id: "QKBAD00002",
					amount: 10_100,
					matched_invoice_id: invoice.id,
				},
				{
					provider_transaction_id: "QKBAD00003",
					amount: 10_000,
					matched_invoice_id: null,
				},
				{
					provider_transaction_id: "QKBAD00004",
					amount: 10_000,
					matched_invoice_id: null,
				},
			]);
			expect(await invoiceRow(invoice.id)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 10_000,
			});
			expect(await capturedMinor()).toBe(15_100);
			const { rows: balance } = await kit.pool.query<{ held: number }>(
				`select (sum(amount) filter (where direction = 'CREDIT') - coalesce(sum(amount) filter (where direction = 'DEBIT'), 0))::int as held
				   from ledger_entries where account = 'CUSTOMER_BALANCE'`,
			);
			expect(balance[0]!.held).toBe(5_100);
			const { rows: refunds } = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from refunds",
			);
			expect(refunds[0]!.n).toBe(0);
		});

		test("a refund of a payment settled by the status query reverses the pulled M-PESA receipt", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 2_550);
			const stk = await seedStkIntent(customer, invoice.id, 2_550);
			const intent = await settleByStatusQuery(stk);
			const msisdn = customer.phone_number!.replace("+", "");
			const billRef = stkAccountReference(intent);
			await recordPulled({
				transId: "QKOTHERPHN",
				billRef,
				amountMinor: 2_600,
				msisdn: "254799999990",
			});
			await recordPulled({
				transId: "QKTOOEARLY",
				billRef,
				amountMinor: 2_600,
				msisdn,
				atMs: Date.now() - 3_600_000,
			});
			await recordPulled({
				transId: "QKOTHERAMT",
				billRef,
				amountMinor: 2_500,
				msisdn,
			});
			await recordPulled({
				transId: "QKPULLED01",
				billRef,
				amountMinor: 2_600,
				msisdn,
			});

			const refundId = await startRefund(stk.id, customer.id, 2_550);
			const reverse = stubReverse();
			await initiateRefund(refundId);

			expect(reverse.mock.calls.map(([input]) => input.transaction_id)).toEqual(
				["QKPULLED01"],
			);
			expect(
				stkReceiptNumber(
					(await kit.internalAdapter.findLatestPaymentAttempts([stk.id])).get(
						addPrefix("payment_intents", stk.id),
					)!,
				),
			).toBe("QKPULLED01");
			expect(await receiptHolder("QKPULLED01")).toBe(stk.id);
			expect(await receiptHolder("QKOTHERPHN")).toBeNull();
			expect((await refundRow(refundId)).provider_reference).toBe(
				"oc_QKPULLED01",
			);
		});

		test("a refund of a payment pushed with the invoice-prefix AccountReference reverses its pulled receipt", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 2_550);
			const stk = await seedStkIntent(customer, invoice.id, 2_550);
			const intent = await settleByStatusQuery(stk);
			await recordPulled({
				transId: "QKLEGACY01",
				billRef: intent.invoice_id!.slice(0, 12),
				amountMinor: 2_600,
				msisdn: customer.phone_number!.replace("+", ""),
			});

			const refundId = await startRefund(stk.id, customer.id, 2_550);
			const reverse = stubReverse();
			await initiateRefund(refundId);

			expect(reverse.mock.calls.map(([input]) => input.transaction_id)).toEqual(
				["QKLEGACY01"],
			);
			expect(await receiptHolder("QKLEGACY01")).toBe(stk.id);
		});

		test("with no receipt yet the refund waits without reversing, and a late STK callback releases it", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 4_000);
			const stk = await seedStkIntent(customer, invoice.id, 4_000);
			await settleByStatusQuery(stk);
			const refundId = await startRefund(stk.id, customer.id, 4_000);
			const reverse = stubReverse();

			await sendRefund(refundId, reverse);
			await sendRefund(refundId, reverse);

			expect(reverse).not.toHaveBeenCalled();
			const waiting = await refundRow(refundId);
			expect(waiting.status).toBe(RefundStatus.PROCESSING);
			expect(waiting.provider_metadata?.awaiting_receipt).toBe(true);
			expect(await queuedRefundSends()).toEqual([]);

			await deliverStk(stkBody(stk.checkoutRequestId, 0, 4_000, "QKLATECB01"));
			expect(transactionStatusQueries).toEqual(["QKLATECB01"]);
			expect(await queuedRefundSends()).toEqual([]);
			await sendRefund(refundId, reverse);
			expect(reverse).not.toHaveBeenCalled();

			const confirmed = await confirmReceiptByTransactionStatus(
				"QKLATECB01",
				4_000,
				customer.phone_number!.replace("+", ""),
			);
			expect(confirmed.matched).toBe(true);
			expect(await queuedRefundSends()).toEqual([stripPrefix(refundId)]);
			await sendRefund(refundId, reverse);

			expect(reverse.mock.calls.map(([input]) => input.transaction_id)).toEqual(
				["QKLATECB01"],
			);
			const sent = await refundRow(refundId);
			expect(sent.provider_reference).toBe("oc_QKLATECB01");
			expect(sent.provider_metadata?.awaiting_receipt).toBeUndefined();
		});

		test("a receipt stored by Transaction Status starts the parked refund at once, and the refund reverses once when its retry also runs", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 4_200);
			const stk = await seedStkIntent(customer, invoice.id, 4_200);
			await settleByStatusQuery(stk);
			const refundId = await startRefund(stk.id, customer.id, 4_200);
			const reverse = stubReverse();
			await sendRefund(refundId, reverse);
			const parked = refundSendJobId(refundId);
			expect(await queues.payment.getJobState(parked)).toBe("unknown");

			await deliverStk(stkBody(stk.checkoutRequestId, 0, 4_200, "QKWAKE0001"));
			expect(await queues.payment.getJobState(parked)).toBe("unknown");
			await confirmReceiptByTransactionStatus(
				"QKWAKE0001",
				4_200,
				customer.phone_number!.replace("+", ""),
			);

			expect(await queues.payment.getJobState(parked)).toBe("waiting");
			const woken = await queues.payment.getJob(parked);
			expect(woken?.data).toMatchObject({
				type: "refund_send",
				data: { refund_id: refundId },
			});
			await sendRefund(refundId, reverse);
			await sendRefund(refundId, reverse);

			expect(reverse.mock.calls.map(([input]) => input.transaction_id)).toEqual(
				["QKWAKE0001"],
			);
			expect((await refundRow(refundId)).provider_reference).toBe(
				"oc_QKWAKE0001",
			);
		});

		test("a paybill receipt matched to the paid intent starts the parked refund at once, and the refund reverses once", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 4_300);
			const stk = await seedStkIntent(customer, invoice.id, 4_300);
			await settleByStatusQuery(stk);
			const refundId = await startRefund(stk.id, customer.id, 4_300);
			const reverse = stubReverse();
			await sendRefund(refundId, reverse);
			const parked = refundSendJobId(refundId);
			expect(await queues.payment.getJobState(parked)).toBe("unknown");

			await recordPulled({
				transId: "QKWAKE0002",
				billRef: stkAccountReference({ id: stk.id }),
				amountMinor: 4_300,
				msisdn: stkPhone.get(stk.checkoutRequestId) ?? "",
			});

			expect(await receiptHolder("QKWAKE0002")).toBe(stk.id);
			expect(await queues.payment.getJobState(parked)).toBe("waiting");
			await sendRefund(refundId, reverse);
			await sendRefund(refundId, reverse);

			expect(reverse.mock.calls.map(([input]) => input.transaction_id)).toEqual(
				["QKWAKE0002"],
			);
		});

		test("a receipt stored while the refund looks for it starts the refund at once", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 4_400);
			const stk = await seedStkIntent(customer, invoice.id, 4_400);
			await settleByStatusQuery(stk);
			const refundId = await startRefund(stk.id, customer.id, 4_400);
			const reverse = stubReverse();
			const lookup =
				kit.internalAdapter.findSettledReceiptForPaymentIntent!.bind(
					kit.internalAdapter,
				);
			const spy = vi
				.spyOn(kit.internalAdapter, "findSettledReceiptForPaymentIntent")
				.mockImplementationOnce(async (paymentIntentId) => {
					const before = await lookup(paymentIntentId);
					await recordPulled({
						transId: "QKWAKE0003",
						billRef: stkAccountReference({ id: stk.id }),
						amountMinor: 4_400,
						msisdn: stkPhone.get(stk.checkoutRequestId) ?? "",
					});
					return before;
				});
			try {
				await sendRefund(refundId, reverse);
			} finally {
				spy.mockRestore();
			}

			expect(await receiptHolder("QKWAKE0003")).toBe(stk.id);
			expect(reverse.mock.calls.map(([input]) => input.transaction_id)).toEqual(
				["QKWAKE0003"],
			);
			await sendRefund(refundId, reverse);
			expect(reverse).toHaveBeenCalledTimes(1);
			expect(
				(await refundRow(refundId)).provider_metadata?.awaiting_receipt,
			).toBeUndefined();
		});

		test("a refund whose receipt never appears within 48 hours fails with a clear reason and frees its amount", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 1_000);
			const stk = await seedStkIntent(customer, invoice.id, 1_000);
			await settleByStatusQuery(stk);
			const refundId = await startRefund(stk.id, customer.id, 1_000);
			const reverse = stubReverse();

			expect(await sendRefund(refundId, reverse)).toMatchObject({
				status: "awaiting_receipt",
			});
			const waiting = await refundRow(refundId);
			expect(waiting.status).toBe(RefundStatus.PROCESSING);
			expect(waiting.provider_metadata?.[AWAITING_RECEIPT_SINCE]).toEqual(
				expect.any(Number),
			);
			await kit.pool.query(
				"update refunds set provider_metadata = $2 where id = $1",
				[
					stripPrefix(refundId),
					{
						...waiting.provider_metadata,
						[AWAITING_RECEIPT_SINCE]: Date.now() - 47 * 60 * 60_000,
					},
				],
			);
			expect(await sendRefund(refundId, reverse)).toMatchObject({
				status: "awaiting_receipt",
			});
			await kit.pool.query(
				"update refunds set provider_metadata = $2 where id = $1",
				[
					stripPrefix(refundId),
					{
						...waiting.provider_metadata,
						[AWAITING_RECEIPT_SINCE]: Date.now() - 49 * 60 * 60_000,
					},
				],
			);

			expect(await sendRefund(refundId, reverse)).toMatchObject({
				status: "receipt_not_found",
			});

			expect(reverse).not.toHaveBeenCalled();
			const failed = await refundRow(refundId);
			expect(failed.status).toBe(RefundStatus.FAILED);
			expect(failed.last_error).toMatchObject({
				code: "reversal_receipt_not_found",
				message:
					"Senly did not find the M-PESA receipt for this payment within 48 hours.",
				provider_code: null,
			});
			expect(await sumRefundAmountHeld(kit.internalAdapter, stk.id)).toBe(0);
		});

		test("a receipt stored after the 48-hour refund lookup but before the refund lock keeps the refund processing", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 1_100);
			const stk = await seedStkIntent(customer, invoice.id, 1_100);
			await settleByStatusQuery(stk);
			const refundId = await startRefund(stk.id, customer.id, 1_100);
			const reverse = stubReverse();
			await sendRefund(refundId, reverse);
			const waiting = await refundRow(refundId);
			await kit.pool.query(
				"update refunds set provider_metadata = $2 where id = $1",
				[
					stripPrefix(refundId),
					{
						...waiting.provider_metadata,
						[AWAITING_RECEIPT_SINCE]: Date.now() - 49 * 60 * 60_000,
					},
				],
			);
			const lookup =
				kit.internalAdapter.findSettledReceiptForPaymentIntent!.bind(
					kit.internalAdapter,
				);
			const spy = vi
				.spyOn(kit.internalAdapter, "findSettledReceiptForPaymentIntent")
				.mockImplementationOnce(async (paymentIntentId) => {
					const before = await lookup(paymentIntentId);
					await recordPulled({
						transId: "QKLATE0048",
						billRef: stkAccountReference({ id: stk.id }),
						amountMinor: 1_100,
						msisdn: stkPhone.get(stk.checkoutRequestId) ?? "",
					});
					return before;
				});
			const outcome = await sendRefund(refundId, reverse).finally(() =>
				spy.mockRestore(),
			);

			expect(outcome).toMatchObject({ status: "awaiting_receipt" });
			expect(await receiptHolder("QKLATE0048")).toBe(stk.id);
			expect(reverse).not.toHaveBeenCalled();
			const kept = await refundRow(refundId);
			expect(kept.status).toBe(RefundStatus.PROCESSING);
			expect(kept.last_error).toBeNull();
		});

		test("of two equally good pulled receipts the first to arrive is claimed; the refund reverses it and the second stays unmatched", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 5_000);
			const stk = await seedStkIntent(customer, invoice.id, 5_000);
			const intent = await settleByStatusQuery(stk);
			const msisdn = customer.phone_number!.replace("+", "");
			for (const transId of ["QKTWIN0001", "QKTWIN0002"]) {
				await recordPulled({
					transId,
					billRef: stkAccountReference(intent),
					amountMinor: 5_000,
					msisdn,
				});
			}
			const refundId = await startRefund(stk.id, customer.id, 5_000);
			const reverse = stubReverse();

			await initiateRefund(refundId);

			expect(reverse.mock.calls.map(([input]) => input.transaction_id)).toEqual(
				["QKTWIN0001"],
			);
			expect(
				(await refundRow(refundId)).provider_metadata?.awaiting_receipt,
			).toBeUndefined();
			expect(await receiptHolder("QKTWIN0001")).toBe(stk.id);
			expect(await receiptHolder("QKTWIN0002")).toBeNull();
		});

		test.each([
			{ firstReceipt: "still awaiting Transaction Status", confirmed: false },
			{ firstReceipt: "confirmed by Transaction Status", confirmed: true },
		])(
			"a duplicate STK charge on one invoice whose first receipt is $firstReceipt refunds the second charge's receipt, not the first",
			async ({ confirmed }) => {
				const customer = await seedCustomer();
				const invoice = await seedOpenInvoice(customer.id, 6_000);
				const first = await seedStkIntent(customer, invoice.id, 6_000);
				await kit.pool.query(
					"update payment_intents set status = 'CANCELED', canceled_at = now() where id = $1",
					[first.id],
				);
				const second = await seedStkIntent(customer, invoice.id, 6_000);
				const secondIntent = await settleByStatusQuery(second);
				await (confirmed ? deliverStkWithConfirmedReceipt : deliverStk)(
					stkBody(first.checkoutRequestId, 0, 6_000, "QKFIRST001"),
				);
				expect(await refundsFor(first.id)).toEqual([
					{ amount: 6_000, status: RefundStatus.PROCESSING },
				]);
				const msisdn = customer.phone_number!.replace("+", "");
				for (const transId of ["QKFIRST001", "QKSECOND01"]) {
					await recordPulled({
						transId,
						billRef: stkAccountReference(secondIntent),
						amountMinor: 6_000,
						msisdn,
					});
				}
				const refundId = await startRefund(second.id, customer.id, 6_000);
				const reverse = stubReverse();

				await initiateRefund(refundId);

				expect(
					reverse.mock.calls.map(([input]) => input.transaction_id),
				).toEqual(["QKSECOND01"]);
				expect(await receiptHolder("QKFIRST001")).toBe(
					confirmed ? first.id : null,
				);
				expect(await receiptHolder("QKSECOND01")).toBe(second.id);
			},
		);

		test("30 concurrent refunds of status-query payments each claim their own pulled receipt exactly once", async () => {
			const customer = await seedCustomer();
			const msisdn = customer.phone_number!.replace("+", "");
			const paid: { intentId: string; receipt: string; amount: number }[] = [];
			for (let i = 0; i < 30; i++) {
				const amount = 100 * (i + 1);
				const invoice = await seedOpenInvoice(customer.id, amount);
				const stk = await seedStkIntent(customer, invoice.id, amount);
				const intent = await settleByStatusQuery(stk);
				const receipt = `QKBULK${String(i).padStart(4, "0")}`;
				paid.push({ intentId: stk.id, receipt, amount });
				await recordPulled({
					transId: receipt,
					billRef: stkAccountReference(intent),
					amountMinor: amount,
					msisdn,
				});
			}
			const refundIds = await Promise.all(
				paid.map((p) => startRefund(p.intentId, customer.id, p.amount)),
			);
			const reverse = stubReverse();

			await Promise.all(refundIds.map((refundId) => initiateRefund(refundId)));

			const sent = reverse.mock.calls.map(([input]) => input.transaction_id);
			expect(sent.toSorted()).toEqual(paid.map((p) => p.receipt).toSorted());
			for (const p of paid) {
				expect(await receiptHolder(p.receipt)).toBe(p.intentId);
			}
		}, 120_000);
	},
);
