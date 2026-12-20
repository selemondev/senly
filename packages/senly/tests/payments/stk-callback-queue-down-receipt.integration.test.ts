import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Currency, PaymentIntentStatus, RefundStatus } from "@senly/shared";
import { APIError } from "better-call";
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

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { receiveDarajaCallback } from "@/core/api/routes/payment-intents/index";
import { createRefund, processRefund } from "@/core/api/routes/refunds/index";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	currentPromptRound,
	readAttemptRound,
} from "@/core/payments/attempts/attempt-rounds";
import { stkReceiptNumber } from "@/core/payments/stk-receipt";
import { processTransactionStatusResult } from "@/core/providers/daraja/process";
import { formatDarajaTimestamp } from "@/core/providers/daraja/time";
import type {
	DarajaClient,
	ReversalRequest,
} from "@/core/providers/daraja/types";
import {
	handlePaymentCallbackDurable,
	handlePaymentStatusCheck,
	handleStkReceiptVerification,
} from "@/core/queue/workers/payments";
import { handleRefundInitiation } from "@/core/queue/workers/refunds";
import type {
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type {
	InternalQueues,
	PaymentJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createDarajaBreakers,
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
import {
	seedStkPrompt,
	seedStkRound,
} from "@/test-support/stk-prompt-attempts";

const paymentRegistry = createTestPaymentRegistry();

const SAFARICOM_IP = "196.201.214.200";
const PHONE = "254722000111";
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type Job = PaymentJobData;

// STRUCTURAL: extracts the HTTP status code from any thrown API or endpoint error.
const statusOf = (error: unknown) => {
	const cause = error instanceof EndpointError ? error.cause : error;
	if (cause instanceof ApiError) return Number(cause.statusCode);
	if (cause instanceof APIError) return cause.statusCode;
	return 500;
};

describe.skipIf(integrationUnavailableReason() !== null)(
	"an STK success callback that arrives while the payment queue is down (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let context: PaymentContext;
		let queueDown = false;
		const jobs: Job[] = [];
		const scheduled: Array<{
			data: Parameters<typeof handleStkReceiptVerification>[0];
			delay: number;
		}> = [];
		let failTransactionStatus = false;
		let failStkQuery = false;
		let refuseStkQuery = false;
		const events: Array<{ type: string; data: unknown }> = [];
		const delayOf = new WeakMap<object, number>();
		const queues = partialFake<InternalQueues>({
			payment: partialFake<InternalQueues["payment"]>({
				add: async (name: string, data: Job, opts?: { delay?: number }) => {
					if (queueDown) throw new Error("Connection is closed.");
					if (data.type === "stk_receipt_verification") {
						scheduled.push({ data: data.data, delay: opts?.delay ?? 0 });
						return { id: `${name}-${scheduled.length}` };
					}
					if (data.type === "receipt_verify" && data.data.callback) {
						scheduled.push({
							data: {
								attempt: data.data.attempt ?? 0,
								callback: data.data.callback,
							},
							delay: opts?.delay ?? 0,
						});
						return { id: `${name}-${scheduled.length}` };
					}
					jobs.push(data);
					delayOf.set(data, opts?.delay ?? 0);
					return { id: `${name}-${jobs.length}` };
				},
				getJob: async () => undefined,
			}),
		});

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
			vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", "");
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			context = partialFake<PaymentRequestContext>({
				options: partialFake<PaymentContext["options"]>({
					version: DEFAULT_VERSION,
					trustedIpHeaders: ["x-real-ip"],
					redis: ioRedisAdapter({
						client: raw,
						keyPrefix: `stk-queue-down-${Date.now()}:`,
					}),
				}),
				secret: "stk-queue-down-secret-0123456789abcdef",
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				runtimeEvents: {
					emit: <T extends { type: string; data: unknown }>(value: T) => {
						events.push(value);
						return value;
					},
				},
				plugins: [],
				pluginEvents: {},
				requestId: "req_stk_queue_down",
				logger: partialFake<PaymentContext["logger"]>({
					info: () => {},
					warn: () => {},
					error: () => {},
				}),
				paymentRegistry,
			});
		}, 180_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			raw?.disconnect();
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			jobs.length = 0;
			issuedQueries.length = 0;
			scheduled.length = 0;
			failTransactionStatus = false;
			failStkQuery = false;
			refuseStkQuery = false;
			events.length = 0;
			queueDown = false;
		}, 120_000);

		afterEach(() => {
			vi.useRealTimers();
			vi.restoreAllMocks();
		});

		const seedProcessingStk = async (phone = PHONE) => {
			const checkout = `ws_CO_${randomUUID().slice(0, 12)}`;
			const merchant = `mr_${checkout}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `queue-down-${randomUUID()}@example.com`,
				first_name: "Otieno",
				phone_number: `+${phone}`,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: `+${phone}`,
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const intentId = stripPrefix(intent.id);
			await kit.pool.query(
				`update payment_intents set status = 'PROCESSING' where id = $1`,
				[intentId],
			);
			const round = await seedStkRound(kit, intentId);
			await seedStkPrompt(kit, intentId, checkout, { key: round });
			await kit.pool.query(
				`update payment_attempts set raw = coalesce(raw, '{}'::jsonb) || $2::jsonb where id = $1`,
				[stripPrefix(round), JSON.stringify({ merchant_request_id: merchant })],
			);
			return { intentId, checkout, merchant };
		};

		const deliverSuccessCallback = async (
			checkout: string,
			merchant: string,
			receipt: string,
		) => {
			try {
				// SAFETY: direct-call test invocation of the Daraja callback endpoint.
				const callbackEndpoint = receiveDarajaCallback() as DirectEndpoint;
				await callbackEndpoint({
					context,
					request: new Request(
						"https://merchant.example.com/payment_intents/callback",
						{
							method: "POST",
							headers: { "x-real-ip": SAFARICOM_IP },
							body: JSON.stringify({
								Body: {
									stkCallback: {
										MerchantRequestID: merchant,
										CheckoutRequestID: checkout,
										ResultCode: 0,
										ResultDesc:
											"The service request is processed successfully.",
										CallbackMetadata: {
											Item: [
												{ Name: "Amount", Value: 10 },
												{ Name: "MpesaReceiptNumber", Value: receipt },
												{ Name: "TransactionDate", Value: 20261109120000 },
												{ Name: "PhoneNumber", Value: Number(PHONE) },
											],
										},
									},
								},
							}),
						},
					),
				});
				return 200;
			} catch (error) {
				return statusOf(error);
			}
		};

		const issuedQueries: string[] = [];
		const breakers = createDarajaBreakers();

		const darajaClientFor = (checkout: string, merchant: string) =>
			testDarajaAdapterFor(
				partialFake<DarajaClient>({
					stkQuery: async () => {
						if (failStkQuery) throw new Error("STK Query is unavailable.");
						if (refuseStkQuery) {
							return {
								ResponseCode: "1",
								ResponseDescription: "The service request was refused.",
								MerchantRequestID: merchant,
								CheckoutRequestID: checkout,
								ResultCode: "",
								ResultDesc: "",
							};
						}
						return {
							ResponseCode: "0",
							ResponseDescription:
								"The service request has been accepted successfully",
							MerchantRequestID: merchant,
							CheckoutRequestID: checkout,
							ResultCode: "0",
							ResultDesc: "The service request is processed successfully.",
						};
					},
					transactionStatusQuery: async (request: {
						transaction_id?: string;
					}) => {
						issuedQueries.push(request.transaction_id ?? "");
						if (failTransactionStatus)
							throw new Error("Daraja is unavailable.");
						return {
							OriginatorConversationID: `oc_${issuedQueries.length}`,
							ConversationID: `AG_${issuedQueries.length}`,
							ResponseCode: "0",
							ResponseDescription: "Accept the service request successfully.",
						};
					},
				}),
			);

		const runQueued = async (checkout: string, merchant: string) => {
			for (const job of jobs.splice(0)) {
				if (job.type !== "callback") continue;
				await handlePaymentCallbackDurable(
					job.data,
					context,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
					{
						queues,
						breakers,
						darajaAdapterFor: darajaClientFor(checkout, merchant),
					},
				);
			}
		};

		const settleThroughStatusQuery = async (
			intentId: string,
			checkout: string,
			merchant: string,
		) => {
			await handlePaymentStatusCheck(
				{
					payment_intent_id: intentId,
					provider: "DARAJA",
					provider_account_id: "600000",
					provider_transaction_id: checkout,
					attempt: 1,
					max_attempts: 3,
					initiation_attempt: currentPromptRound(
						await readAttemptRound(kit.internalAdapter, intentId),
					),
				},
				context,
				kit.internalAdapter,
				queues,
				breakers,
				darajaClientFor(checkout, merchant),
			);
			await runQueued(checkout, merchant);
		};

		const completedResult = (receipt: string) => ({
			ReceiptNo: receipt,
			TransactionStatus: "Completed",
			Amount: "10.00",
			DebitPartyName: `${PHONE} - OTIENO`,
			FinalisedTime: formatDarajaTimestamp(Date.now()),
		});

		const deliverStatusResult = async (
			originator: string,
			parameters: Record<string, string>,
			checkout: string,
			merchant: string,
		) => {
			const outcome = await processTransactionStatusResult(context, {
				Result: {
					ConversationID: `AG_${originator}`,
					OriginatorConversationID: originator,
					ResultCode: 0,
					ResultDesc: "The service request is processed successfully.",
					ResultType: 0,
					TransactionID: parameters.ReceiptNo ?? "",
					ResultParameters: {
						ResultParameter: Object.entries(parameters).map(([Key, Value]) => ({
							Key,
							Value,
						})),
					},
				},
			});
			await runQueued(checkout, merchant);
			return outcome;
		};

		const storedCallback = async () => {
			const { rows } = await kit.pool.query<{
				outcome: string;
				http_status: number | null;
				body: unknown;
			}>("select outcome, http_status, body from provider_callbacks");
			return rows;
		};

		test("a payment whose success callback met a down queue keeps the callback's M-PESA receipt once a status query settles it", async () => {
			const { intentId, checkout, merchant } = await seedProcessingStk();
			const receipt = `TK${randomUUID().slice(0, 8).toUpperCase()}`;

			queueDown = true;
			const answered = await deliverSuccessCallback(
				checkout,
				merchant,
				receipt,
			);
			queueDown = false;
			const stored = await storedCallback();
			await settleThroughStatusQuery(intentId, checkout, merchant);
			const settled = await kit.internalAdapter.findPaymentIntentById(intentId);

			expect({
				answered,
				stored: stored.map((row) => ({
					outcome: row.outcome,
					http_status: row.http_status,
					keepsReceipt: JSON.stringify(row.body).includes(receipt),
				})),
				status: settled?.status,
			}).toEqual({
				answered: 500,
				stored: [{ outcome: "failed", http_status: 500, keepsReceipt: true }],
				status: PaymentIntentStatus.SUCCEEDED,
			});
			const receiptOf = async (id: string) =>
				stkReceiptNumber(
					(await kit.internalAdapter.findLatestPaymentAttempts([id])).get(
						addPrefix("payment_intents", id),
					)!,
				);
			expect(
				await receiptOf(intentId),
				"the status query settles without the unconfirmed receipt",
			).toBeNull();
			expect(issuedQueries).toEqual([receipt]);

			await deliverStatusResult(
				"oc_1",
				completedResult(receipt),
				checkout,
				merchant,
			);
			expect(await receiptOf(intentId)).toBe(receipt);
		});

		const driveCallbackRetries = async (
			checkout: string,
			merchant: string,
			forMs: number,
		) => {
			const startedAt = Date.now();
			let runs = 0;
			while (Date.now() - startedAt < forMs) {
				const next = jobs.find((job) => job.type === "callback");
				if (!next) break;
				jobs.splice(jobs.indexOf(next), 1);
				vi.setSystemTime(Date.now() + (delayOf.get(next) ?? 0));
				runs += 1;
				await handlePaymentCallbackDurable(
					next.data,
					context,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
					{
						queues,
						breakers: createDarajaBreakers(),
						darajaAdapterFor: darajaClientFor(checkout, merchant),
					},
				);
			}
			return { runs, elapsedMs: Date.now() - startedAt };
		};

		const retryAttempts = () =>
			events.flatMap((event) => {
				if (event.type !== "payment_intent.retry_scheduled") return [];
				// SAFETY: retry_scheduled events carry numeric attempt and max_attempts details.
				const { details } = event.data as {
					details: { attempt: number; max_attempts: number };
				};
				return [
					{ attempt: details.attempt, max_attempts: details.max_attempts },
				];
			});

		test("a success callback that outlives a 25-minute STK Query outage settles the payment and stores its M-PESA receipt once Transaction Status confirms it", async () => {
			vi.useFakeTimers({ toFake: ["Date"] });
			const { intentId, checkout, merchant } = await seedProcessingStk();
			const receipt = `TK${randomUUID().slice(0, 8).toUpperCase()}`;
			const outageMs = 25 * 60_000;
			const startedAt = Date.now();

			failStkQuery = true;
			failTransactionStatus = true;
			const answered = await deliverSuccessCallback(
				checkout,
				merchant,
				receipt,
			);
			await driveCallbackRetries(checkout, merchant, outageMs);
			const duringOutage =
				await kit.internalAdapter.findPaymentIntentById(intentId);
			const callbackStillQueued = jobs.some((job) => job.type === "callback");

			vi.setSystemTime(Math.max(Date.now(), startedAt + outageMs));
			failStkQuery = false;
			failTransactionStatus = false;
			await runQueued(checkout, merchant);
			const settled = await kit.internalAdapter.findPaymentIntentById(intentId);

			const pendingReceipt = stkReceiptNumber(
				(await kit.internalAdapter.findLatestPaymentAttempts([intentId])).get(
					addPrefix("payment_intents", intentId),
				)!,
			);
			await deliverStatusResult(
				`oc_${issuedQueries.length}`,
				completedResult(receipt),
				checkout,
				merchant,
			);
			const confirmedAttempt = (
				await kit.internalAdapter.findLatestPaymentAttempts([intentId])
			).get(addPrefix("payment_intents", intentId));

			expect({
				answered,
				duringOutage: duringOutage?.status,
				callbackStillQueued,
				status: settled?.status,
				pendingReceipt,
				receipt: confirmedAttempt ? stkReceiptNumber(confirmedAttempt) : null,
			}).toEqual({
				answered: 200,
				duringOutage: PaymentIntentStatus.PROCESSING,
				callbackStillQueued: true,
				status: PaymentIntentStatus.SUCCEEDED,
				pendingReceipt: null,
				receipt,
			});
		});

		test("a permanent STK Query outage drops the callback 24 hours after it arrived and never reports an attempt past the maximum", async () => {
			vi.useFakeTimers({ toFake: ["Date"] });
			const { intentId, checkout, merchant } = await seedProcessingStk();
			failStkQuery = true;
			await deliverSuccessCallback(checkout, merchant, "TKOUTAGE01");

			const { elapsedMs } = await driveCallbackRetries(
				checkout,
				merchant,
				48 * 60 * 60_000,
			);
			const stored = await storedCallback();
			const intent = await kit.internalAdapter.findPaymentIntentById(intentId);
			const attempts = retryAttempts();

			expect({
				queued: jobs.some((job) => job.type === "callback"),
				status: intent?.status,
				dropped: stored.map((row) => row.outcome),
				pastCutoff: elapsedMs >= 24 * 60 * 60_000,
				withinOneRetryOfCutoff: elapsedMs < 24 * 60 * 60_000 + 15 * 60_000,
				attemptsWithinMax: attempts.every(
					({ attempt, max_attempts }) => attempt <= max_attempts,
				),
			}).toEqual({
				queued: false,
				status: PaymentIntentStatus.PROCESSING,
				dropped: ["dropped"],
				pastCutoff: true,
				withinOneRetryOfCutoff: true,
				attemptsWithinMax: true,
			});
		});

		test("a refused STK Query keeps the four bounded re-queries and then drops the callback", async () => {
			vi.useFakeTimers({ toFake: ["Date"] });
			const { intentId, checkout, merchant } = await seedProcessingStk();
			refuseStkQuery = true;
			await deliverSuccessCallback(checkout, merchant, "TKREFUSE01");

			const { runs, elapsedMs } = await driveCallbackRetries(
				checkout,
				merchant,
				60 * 60_000,
			);
			const stored = await storedCallback();
			const intent = await kit.internalAdapter.findPaymentIntentById(intentId);

			expect({
				runs,
				elapsedMs,
				queued: jobs.some((job) => job.type === "callback"),
				status: intent?.status,
				dropped: stored.map((row) => row.outcome),
				attempts: retryAttempts(),
			}).toEqual({
				runs: 5,
				elapsedMs: 22.5 * 60_000,
				queued: false,
				status: PaymentIntentStatus.PROCESSING,
				dropped: ["dropped"],
				attempts: [2, 3, 4, 5].map((attempt) => ({ attempt, max_attempts: 5 })),
			});
		});

		test.each([
			{ name: "a different amount", change: { Amount: "11.00" } },
			{
				name: "a different payer",
				change: { DebitPartyName: "254711999888 - OTHER" },
			},
			{ name: "a different receipt", change: { ReceiptNo: "TKOTHER999" } },
			{ name: "a Reversed status", change: { TransactionStatus: "Reversed" } },
		])(
			"a Transaction Status Result with $name never stores the callback's receipt",
			async ({ change }) => {
				const { intentId, checkout, merchant } = await seedProcessingStk();
				const receipt = `TK${randomUUID().slice(0, 8).toUpperCase()}`;
				queueDown = true;
				await deliverSuccessCallback(checkout, merchant, receipt);
				queueDown = false;
				await settleThroughStatusQuery(intentId, checkout, merchant);
				const outcome = await deliverStatusResult(
					"oc_1",
					{ ...completedResult(receipt), ...change },
					checkout,
					merchant,
				);
				const after = (
					await kit.internalAdapter.findLatestPaymentAttempts([intentId])
				).get(addPrefix("payment_intents", intentId));

				expect(outcome.matched).toBe(false);
				expect(stkReceiptNumber(after!)).toBeNull();
			},
		);

		test("two failed callbacks for one checkout request that carry different receipts verify neither", async () => {
			const { intentId, checkout, merchant } = await seedProcessingStk();
			queueDown = true;
			await deliverSuccessCallback(checkout, merchant, "TKFIRST001");
			await deliverSuccessCallback(checkout, merchant, "TKSECOND02");
			queueDown = false;
			await settleThroughStatusQuery(intentId, checkout, merchant);
			const settled = await kit.internalAdapter.findPaymentIntentById(intentId);
			const settledAttempt = (
				await kit.internalAdapter.findLatestPaymentAttempts([intentId])
			).get(addPrefix("payment_intents", intentId));

			expect(settled?.status).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(stkReceiptNumber(settledAttempt!)).toBeNull();
			expect(issuedQueries).toEqual([]);
		});

		test("a verified receipt already recorded for another payment intent is not stored on this one", async () => {
			const { intentId, checkout, merchant } = await seedProcessingStk();
			const other = await seedProcessingStk("254711000333");
			const receipt = `TK${randomUUID().slice(0, 8).toUpperCase()}`;
			await kit.internalAdapter.createPaymentReceipt({
				currency: "KES",
				provider: "DARAJA",
				provider_transaction_id: receipt,
				payment_reference: "ACCT0001",
				amount: 1_000,
				provider_transaction_time: "20261109120000",
				occurred_at: Math.floor(Date.now() / 1000),
				account: "600000",
				payer_phone_number: `+${PHONE}`,
				payer_is_masked: false,
				payment_intent_id: other.intentId,
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "1000",
			});
			queueDown = true;
			await deliverSuccessCallback(checkout, merchant, receipt);
			queueDown = false;
			await settleThroughStatusQuery(intentId, checkout, merchant);
			await deliverStatusResult(
				"oc_1",
				completedResult(receipt),
				checkout,
				merchant,
			);
			const after = (
				await kit.internalAdapter.findLatestPaymentAttempts([intentId])
			).get(addPrefix("payment_intents", intentId));

			expect(stkReceiptNumber(after!)).toBeNull();
		});

		const runScheduledVerification = async (
			checkout: string,
			merchant: string,
		) => {
			const next = scheduled.shift();
			if (!next) return null;
			await handleStkReceiptVerification(
				next.data,
				context,
				kit.internalAdapter,
				queues,
				darajaClientFor(checkout, merchant),
			);
			return next.delay;
		};

		test("a payment writes one SETTLED receipt under its M-PESA receipt number once Transaction Status confirms it, and a retried callback adds none", async () => {
			const { intentId, checkout, merchant } = await seedProcessingStk();
			const receipt = `TK${randomUUID().slice(0, 8).toUpperCase()}`;
			await deliverSuccessCallback(checkout, merchant, receipt);
			await runQueued(checkout, merchant);
			const { rows: beforeCheck } = await kit.pool.query(
				"select id from payment_receipts where payment_intent_id = $1",
				[intentId],
			);
			await deliverStatusResult(
				`oc_${issuedQueries.length}`,
				completedResult(receipt),
				checkout,
				merchant,
			);
			await deliverSuccessCallback(checkout, merchant, receipt);
			await runQueued(checkout, merchant);
			await deliverStatusResult(
				`oc_${issuedQueries.length}`,
				completedResult(receipt),
				checkout,
				merchant,
			);
			expect(beforeCheck).toEqual([]);

			const settled = await kit.internalAdapter.findPaymentIntentById(intentId);
			const { rows } = await kit.pool.query<{
				provider_transaction_id: string;
				status: string;
				asset_amount: string;
			}>(
				"select provider_transaction_id, status, asset_amount from payment_receipts where payment_intent_id = $1",
				[intentId],
			);
			expect({ status: settled?.status, receipts: rows }).toEqual({
				status: PaymentIntentStatus.SUCCEEDED,
				receipts: [
					{
						provider_transaction_id: receipt,
						status: "SETTLED",
						asset_amount: "1000",
					},
				],
			});
		});

		test("a Transaction Status request that throws still queues the succeeded event and a later retry verifies the receipt", async () => {
			const { intentId, checkout, merchant } = await seedProcessingStk();
			const receipt = `TK${randomUUID().slice(0, 8).toUpperCase()}`;
			queueDown = true;
			await deliverSuccessCallback(checkout, merchant, receipt);
			queueDown = false;
			failTransactionStatus = true;
			await settleThroughStatusQuery(intentId, checkout, merchant);
			const settled = await kit.internalAdapter.findPaymentIntentById(intentId);
			const settledAttempt = (
				await kit.internalAdapter.findLatestPaymentAttempts([intentId])
			).get(addPrefix("payment_intents", intentId));
			const { rows: events } = await kit.pool.query<{ type: string }>(
				"select type from events where type = 'payment_intent.succeeded'",
			);

			expect(settled?.status).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(events).toHaveLength(1);
			expect(stkReceiptNumber(settledAttempt!)).toBeNull();
			expect(scheduled.map((job) => job.delay)).toEqual([5 * 60_000]);

			failTransactionStatus = false;
			await runScheduledVerification(checkout, merchant);
			await deliverStatusResult(
				`oc_${issuedQueries.length}`,
				completedResult(receipt),
				checkout,
				merchant,
			);
			const verified = (
				await kit.internalAdapter.findLatestPaymentAttempts([intentId])
			).get(addPrefix("payment_intents", intentId));
			expect(stkReceiptNumber(verified!)).toBe(receipt);
		});

		test("a payment settled by a job without a receipt, as the status_poll sweep does, still verifies the queue-down callback's receipt", async () => {
			const { intentId, checkout, merchant } = await seedProcessingStk();
			const receipt = `TK${randomUUID().slice(0, 8).toUpperCase()}`;
			queueDown = true;
			await deliverSuccessCallback(checkout, merchant, receipt);
			queueDown = false;
			await handlePaymentCallbackDurable(
				{
					provider: "DARAJA",
					provider_account_id: "600000",
					payment_intent_id: intentId,
					provider_transaction_id: checkout,
					provider_event_id: `sweep-${randomUUID()}`,
					provider_event_payload_hash: "sweep-hash",
					amount: 1_000,
					result_code: 0,
					result_description:
						"Recovered via provider status query (status_poll sweep).",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
				{
					queues,
					breakers,
					darajaAdapterFor: darajaClientFor(checkout, merchant),
				},
			);
			await deliverStatusResult(
				"oc_1",
				completedResult(receipt),
				checkout,
				merchant,
			);
			const after = (
				await kit.internalAdapter.findLatestPaymentAttempts([intentId])
			).get(addPrefix("payment_intents", intentId));

			expect(issuedQueries[0]).toBe(receipt);
			expect(stkReceiptNumber(after!)).toBe(receipt);
		});

		test("a Transaction Status Result that never arrives is asked again at 5 minutes, 30 minutes, 2 hours and 6 hours, then stops", async () => {
			const { intentId, checkout, merchant } = await seedProcessingStk();
			const receipt = `TK${randomUUID().slice(0, 8).toUpperCase()}`;
			queueDown = true;
			await deliverSuccessCallback(checkout, merchant, receipt);
			queueDown = false;
			await settleThroughStatusQuery(intentId, checkout, merchant);

			const delays: number[] = [];
			for (;;) {
				const delay = await runScheduledVerification(checkout, merchant);
				if (delay === null) break;
				delays.push(delay);
			}
			const after = (
				await kit.internalAdapter.findLatestPaymentAttempts([intentId])
			).get(addPrefix("payment_intents", intentId));

			expect(delays).toEqual([
				5 * 60_000,
				25 * 60_000,
				90 * 60_000,
				240 * 60_000,
			]);
			expect(issuedQueries).toEqual([
				receipt,
				receipt,
				receipt,
				receipt,
				receipt,
			]);
			expect(stkReceiptNumber(after!)).toBeNull();
		});

		test("a Transaction Status Result that contradicts the receipt stops the retries", async () => {
			const { intentId, checkout, merchant } = await seedProcessingStk();
			const receipt = `TK${randomUUID().slice(0, 8).toUpperCase()}`;
			queueDown = true;
			await deliverSuccessCallback(checkout, merchant, receipt);
			queueDown = false;
			await settleThroughStatusQuery(intentId, checkout, merchant);
			await deliverStatusResult(
				"oc_1",
				{ ...completedResult(receipt), Amount: "11.00" },
				checkout,
				merchant,
			);
			await runScheduledVerification(checkout, merchant);

			expect(issuedQueries).toEqual([receipt]);
			expect(scheduled).toHaveLength(0);
		});

		test("a refund for a payment whose success callback met a down queue sends a reversal for the callback's receipt", async () => {
			const { intentId, checkout, merchant } = await seedProcessingStk();
			const receipt = `TK${randomUUID().slice(0, 8).toUpperCase()}`;
			queueDown = true;
			await deliverSuccessCallback(checkout, merchant, receipt);
			queueDown = false;
			await settleThroughStatusQuery(intentId, checkout, merchant);
			await deliverStatusResult(
				"oc_1",
				completedResult(receipt),
				checkout,
				merchant,
			);
			await kit.pool.query(
				`alter table payment_intents disable trigger senly_guard_payment_intents_update;
				 update payment_intents set completed_at = now() - interval '49 hours' where id = '${intentId}';
				 alter table payment_intents enable always trigger senly_guard_payment_intents_update;`,
			);
			const reverse = vi.fn(async (_request: ReversalRequest) => {
				const originator = `oc_${randomUUID()}`;
				return {
					OriginatorConversationID: originator,
					ConversationID: `AG_${originator}`,
					ResponseCode: "0",
					ResponseDescription: "Accept the service request successfully.",
				};
			});
			stubDarajaReversal(paymentRegistry, reverse);

			// SAFETY: direct-call test invocation of the refund creation endpoint.
			const createRefundEndpoint = createRefund(rateLimiters) as DirectEndpoint;
			const created = await createRefundEndpoint({
				body: { payment_intent_id: `pi_${intentId}`, amount: 1_000 },
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": randomUUID() },
				}),
				asResponse: true,
			});
			if (!(created instanceof Response)) {
				throw new Error("Expected Response");
			}
			const createdBody: { id: string } = await created.json();
			const refundId = createdBody.id;
			// SAFETY: direct-call test invocation of the refund processing endpoint.
			const processRefundEndpoint = processRefund(
				rateLimiters,
			) as DirectEndpoint;
			await processRefundEndpoint({
				body: {},
				params: { id: refundId },
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
			});
			await handleRefundInitiation(
				{
					refund_id: refundId,
					provider: "DARAJA",
					provider_account_id: "600000",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
				createPassThroughBreakers(),
				testDarajaAdapterFor({}),
			);
			const refund = await kit.internalAdapter.findRefundById(refundId);

			expect({
				status: refund?.status,
				error: refund?.last_error?.code ?? null,
				reversedReceipts: reverse.mock.calls.map(
					([request]) => request.transaction_id,
				),
			}).toEqual({
				status: RefundStatus.PROCESSING,
				error: null,
				reversedReceipts: [receipt],
			});
		});
	},
);
