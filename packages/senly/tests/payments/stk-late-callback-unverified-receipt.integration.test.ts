import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Currency, PaymentIntentStatus, RefundStatus } from "@senly/shared";
import { Redis } from "ioredis";
import {
	afterAll,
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
import { attemptProviderMetadata } from "@/core/db/adapters/internal/responses/payment-intent-state";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	currentPromptRound,
	readAttemptRound,
} from "@/core/payments/attempts/attempt-rounds";
import { stkReceiptNumber } from "@/core/payments/stk-receipt";
import { processTransactionStatusResult } from "@/core/providers/daraja/process";
import { unverifiedStkReceipt } from "@/core/providers/daraja/reversal-requests";
import {
	installDarajaSettings,
	requireDarajaSettings,
} from "@/core/providers/daraja/settings";
import { formatDarajaTimestamp } from "@/core/providers/daraja/time";
import { readProviderEnvironment } from "@/core/providers/load";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import {
	handlePaymentCallbackDurable,
	handlePaymentStatusCheck,
} from "@/core/queue/workers/payments";
import { handleRefundInitiation } from "@/core/queue/workers/refunds";
import type {
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createDarajaBreakers,
	createDarajaRegistry,
	createPassThroughBreakers,
	stubDarajaReversal,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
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
const PHONE = "254733000222";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type Job = { type: string; data: never };

describe.skipIf(integrationUnavailableReason() !== null)(
	"a success callback for an STK payment a status query already settled (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let context: PaymentContext;
		const jobs: Job[] = [];
		const queues = partialFake<InternalQueues>({
			payment: {
				add: async (name: string, data: Job) => {
					jobs.push(data);
					return { id: `${name}-${jobs.length}` };
				},
				getJob: async () => undefined,
			},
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
			vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", "");
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			context = partialFake<PaymentRequestContext>({
				options: {
					version: DEFAULT_VERSION,
					trustedIpHeaders: ["x-real-ip"],
					redis: ioRedisAdapter({
						client: raw,
						keyPrefix: `stk-late-receipt-${Date.now()}:`,
					}),
				},
				secret: "stk-late-receipt-secret-0123456789abcdef",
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
				requestId: "req_stk_late_receipt",
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
				paymentRegistry,
			});
		}, 180_000);

		afterAll(async () => {
			vi.restoreAllMocks();
			vi.unstubAllEnvs();
			raw?.disconnect();
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			jobs.length = 0;
			issuedQueries.length = 0;
		}, 120_000);

		const issuedQueries: string[] = [];

		const seedProcessing = async (phone = PHONE) => {
			const checkout = `ws_CO_${randomUUID().slice(0, 12)}`;
			const merchant = `mr_${checkout}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `late-receipt-${randomUUID()}@example.com`,
				first_name: "Mwangi",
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
			return { intentId, checkout, merchant, attemptId: round };
		};

		const darajaClientFor = (checkout: string, merchant: string) =>
			testDarajaAdapterFor({
				stkQuery: async () => ({
					ResponseCode: "0",
					ResponseDescription:
						"The service request has been accepted successfully",
					MerchantRequestID: merchant,
					CheckoutRequestID: checkout,
					ResultCode: "0",
					ResultDesc: "The service request is processed successfully.",
				}),
				transactionStatusQuery: async (request) => {
					issuedQueries.push(request.transaction_id ?? "");
					return {
						OriginatorConversationID: `oc_${issuedQueries.length}`,
						ConversationID: `AG_${issuedQueries.length}`,
						ResponseCode: "0",
						ResponseDescription: "Accept the service request successfully.",
					};
				},
			});

		const breakers = createDarajaBreakers();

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
			return kit.internalAdapter.findPaymentIntentById(intentId);
		};

		const deliverSuccessCallback = async (
			checkout: string,
			merchant: string,
			receipt: string,
		) => {
			// SAFETY: receiveDarajaCallback returns a better-call endpoint callable with this direct input shape.
			await (receiveDarajaCallback() as DirectEndpoint)({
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
									ResultDesc: "The service request is processed successfully.",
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
			await runQueued(checkout, merchant);
		};

		const deliverStatusResult = async (
			originator: string,
			parameters: Record<string, string>,
		) => {
			const result = await processTransactionStatusResult(context, {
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
			return result;
		};

		const receiptOf = async (intentId: string) =>
			stkReceiptNumber(
				(await kit.internalAdapter.findLatestPaymentAttempts([intentId])).get(
					addPrefix("payment_intents", intentId),
				)!,
			);

		const lateCallbackOnSettledPayment = async (receipt: string) => {
			const { intentId, checkout, merchant } = await seedProcessing();
			const settled = await settleThroughStatusQuery(
				intentId,
				checkout,
				merchant,
			);
			expect(
				{
					status: settled?.status,
					receipt: await receiptOf(intentId),
				},
				"the callback reaches a payment the status query settled without a receipt",
			).toEqual({ status: PaymentIntentStatus.SUCCEEDED, receipt: null });
			await deliverSuccessCallback(checkout, merchant, receipt);
			return { intentId, checkout, merchant };
		};

		const completedResult = (receipt: string) => ({
			ReceiptNo: receipt,
			TransactionStatus: "Completed",
			Amount: "10.00",
			DebitPartyName: `${PHONE} - MWANGI`,
			FinalisedTime: formatDarajaTimestamp(Date.now()),
		});

		test("a success callback for a payment settled by status query does not store its MpesaReceiptNumber before M-PESA confirms that receipt", async () => {
			const { intentId } = await lateCallbackOnSettledPayment("TKUNCONF01");

			expect(await receiptOf(intentId)).toBeNull();
			expect(issuedQueries).toEqual(["TKUNCONF01"]);
		});

		test.each([
			{
				name: "a different receipt",
				result: completedResult("TKOTHER002"),
			},
			{
				name: "a different amount",
				result: { ...completedResult("TKFORGED03"), Amount: "11.00" },
			},
			{
				name: "a different payer",
				result: {
					...completedResult("TKFORGED03"),
					DebitPartyName: "254711999888 - OTHER",
				},
			},
			{
				name: "a Reversed status",
				result: {
					...completedResult("TKFORGED03"),
					TransactionStatus: "Reversed",
				},
			},
		])(
			"a Transaction Status Result with $name never stores the callback's receipt",
			async ({ result }) => {
				const { intentId, checkout, merchant } =
					await lateCallbackOnSettledPayment("TKFORGED03");
				const outcome = await deliverStatusResult("oc_1", result);
				await runQueued(checkout, merchant);

				expect(outcome.matched).toBe(false);
				expect(await receiptOf(intentId)).toBeNull();
			},
		);

		test("a successful prompt check captures once and links the late receipt only after verification", async () => {
			const { intentId, checkout, merchant, attemptId } =
				await seedProcessing();
			await seedStkPrompt(kit, intentId, `${checkout}_newer`);
			const daraja = await darajaClientFor(checkout, merchant)(null);
			const deps = {
				context: {
					...context,
					paymentRegistry: createDarajaRegistry(daraja),
				},
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				queues,
				apiVersion: DEFAULT_VERSION,
			};
			const check = { attempt_id: attemptId, network: "mpesa", attempt: 1 };
			await handleAttemptCheck(check, deps);
			await handleAttemptCheck(check, deps);
			await runQueued(checkout, merchant);
			const paid = await kit.internalAdapter.findPaymentIntentById(intentId);
			expect(paid?.status).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(await receiptOf(intentId)).toBeNull();

			await deliverSuccessCallback(checkout, merchant, "TKCONFIRM4");
			expect(await receiptOf(intentId)).toBeNull();
			const outcome = await deliverStatusResult(
				"oc_1",
				completedResult("TKCONFIRM4"),
			);
			await runQueued(checkout, merchant);

			expect(outcome.matched).toBe(true);
			expect(await receiptOf(intentId)).toBe("TKCONFIRM4");
			const { rows } = await kit.pool.query<{
				amount: number;
				currency: string;
			}>(
				`select amount::int, currency from ledger_entries
				 where source_type = 'payment_intent' and source_id = $1
				   and account = 'PROVIDER_CLEARING' and direction = 'DEBIT'`,
				[intentId],
			);
			expect(rows).toEqual([{ amount: 1_000, currency: Currency.KES }]);
		});

		const onTimeSuccessCallback = async (receipt: string) => {
			const { intentId, checkout, merchant } = await seedProcessing();
			await deliverSuccessCallback(checkout, merchant, receipt);
			return { intentId, checkout, merchant };
		};

		const callEndpoint = async (
			endpoint: DirectEndpoint,
			input: DirectEndpointInput,
		): Promise<Response> => {
			const response = await endpoint({ ...input, context, asResponse: true });
			if (!(response instanceof Response)) {
				throw new Error("The endpoint did not answer with a Response");
			}
			return response;
		};

		const requestRefund = async (intentId: string): Promise<string> => {
			const created = await callEndpoint(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				createRefund(rateLimiters) as DirectEndpoint,
				{
					body: { payment_intent_id: `pi_${intentId}`, amount: 1_000 },
					request: new Request("https://merchant.example.com", {
						method: "POST",
						headers: { "idempotency-key": randomUUID() },
					}),
				},
			);
			const { id }: { id: string } = await created.json();
			await callEndpoint(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				processRefund(rateLimiters) as DirectEndpoint,
				{
					body: {},
					params: { id },
					request: new Request("https://merchant.example.com", {
						method: "POST",
					}),
				},
			);
			return id;
		};

		test("an on-time success callback succeeds the payment but stores its MpesaReceiptNumber only after Transaction Status confirms it", async () => {
			const { intentId, checkout, merchant } =
				await onTimeSuccessCallback("TKONTIME01");
			const beforeConfirmation =
				await kit.internalAdapter.findPaymentIntentById(intentId);

			expect({
				status: beforeConfirmation?.status,
				receipt: await receiptOf(intentId),
				queries: issuedQueries,
			}).toEqual({
				status: PaymentIntentStatus.SUCCEEDED,
				receipt: null,
				queries: ["TKONTIME01"],
			});

			const outcome = await deliverStatusResult(
				"oc_1",
				completedResult("TKONTIME01"),
			);
			await runQueued(checkout, merchant);

			expect(outcome.matched).toBe(true);
			expect(await receiptOf(intentId)).toBe("TKONTIME01");
		});

		test("an on-time success callback never stores a receipt that a Transaction Status Result contradicts", async () => {
			const { intentId, checkout, merchant } =
				await onTimeSuccessCallback("TKONTIME02");
			const outcome = await deliverStatusResult(
				"oc_1",
				completedResult("TKOTHER002"),
			);
			await runQueued(checkout, merchant);

			expect(outcome.matched).toBe(false);
			expect(await receiptOf(intentId)).toBeNull();
		});

		test("an on-time success callback claims an unmatched paybill receipt only after Transaction Status confirms it", async () => {
			const receipt = "TKONTIME03";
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
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "1000",
			});
			const { checkout, merchant } = await onTimeSuccessCallback(receipt);
			const findHolder = async () =>
				(
					await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
						"DARAJA",
						"mpesa",
						receipt,
					)
				)?.payment_intent_id ?? null;

			expect(await findHolder()).toBeNull();

			await deliverStatusResult("oc_1", completedResult(receipt));
			await runQueued(checkout, merchant);

			expect(await findHolder()).not.toBeNull();
		});

		test.each([
			{
				name: "another shortcode",
				party: "174379 - OTHER SHOP",
				matched: false,
			},
			{ name: "no shortcode", party: " - OTHER SHOP", matched: false },
			{
				name: "the configured shortcode",
				party: "600000 - SHOP",
				matched: true,
			},
		])(
			"a Transaction Status Result crediting $name is confirmed: $matched",
			async ({ party, matched }) => {
				const { intentId, checkout, merchant } =
					await onTimeSuccessCallback("TKCREDIT01");
				const outcome = await deliverStatusResult("oc_1", {
					...completedResult("TKCREDIT01"),
					CreditPartyName: party,
				});
				await runQueued(checkout, merchant);

				expect(outcome.matched).toBe(matched);
				expect(await receiptOf(intentId)).toBe(matched ? "TKCREDIT01" : null);
			},
		);

		test("a CreditPartyName with no space around the dash still confirms the receipt for the shortcode", async () => {
			const { intentId, checkout, merchant } =
				await onTimeSuccessCallback("TKNOSPACE1");
			const outcome = await deliverStatusResult("oc_1", {
				...completedResult("TKNOSPACE1"),
				CreditPartyName: "600000-SHOP",
			});
			await runQueued(checkout, merchant);

			expect(outcome.matched).toBe(true);
			expect(await receiptOf(intentId)).toBe("TKNOSPACE1");
		});

		test("a CreditPartyName without a parseable number leaves the receipt unconfirmed instead of contradicted, so a later Result can still confirm it", async () => {
			const { intentId, checkout, merchant } =
				await onTimeSuccessCallback("TKGARBLED1");
			const garbled = await deliverStatusResult("oc_1", {
				...completedResult("TKGARBLED1"),
				CreditPartyName: "SHOP LTD",
			});
			await runQueued(checkout, merchant);
			const storedAfterGarbled = await receiptOf(intentId);
			const later = await deliverStatusResult("oc_1", {
				...completedResult("TKGARBLED1"),
				CreditPartyName: "600000 - SHOP",
			});
			await runQueued(checkout, merchant);
			const storedAfterLater = await receiptOf(intentId);

			expect({
				garbled: garbled.matched === false ? garbled.rejection : "matched",
				storedAfterGarbled,
				later: later.matched,
				storedAfterLater,
			}).toEqual({
				garbled: "stk_receipt_not_confirmed",
				storedAfterGarbled: null,
				later: true,
				storedAfterLater: "TKGARBLED1",
			});
		});

		test.each([
			{ party: "5123456 - SHOP", matched: true },
			{ party: "600000 - SHOP", matched: true },
			{ party: "174379 - OTHER SHOP", matched: false },
		])(
			"in till mode a Transaction Status Result crediting $party is confirmed: $matched",
			async ({ party, matched }) => {
				const restoreSettings = installDarajaSettings(
					readProviderEnvironment(),
					{
						ok: true,
						settings: {
							...requireDarajaSettings(),
							stkTarget: { transactionType: "till", tillNumber: "5123456" },
						},
					},
				);
				try {
					const { intentId, checkout, merchant } =
						await onTimeSuccessCallback("TKTILLMODE");
					const outcome = await deliverStatusResult("oc_1", {
						...completedResult("TKTILLMODE"),
						CreditPartyName: party,
					});
					await runQueued(checkout, merchant);

					expect(outcome.matched).toBe(matched);
					expect(await receiptOf(intentId)).toBe(matched ? "TKTILLMODE" : null);
				} finally {
					restoreSettings();
				}
			},
		);

		test("storing a confirmed receipt emits payment_intent.updated with the previous latest_attempt and no provider data or phone", async () => {
			const { intentId, checkout, merchant } =
				await onTimeSuccessCallback("TKEVENT001");
			const { rows: before } = await kit.pool.query(
				"select 1 from events where type = 'payment_intent.updated'",
			);
			await deliverStatusResult("oc_1", completedResult("TKEVENT001"));
			await runQueued(checkout, merchant);
			const { rows } = await kit.pool.query<{
				data: {
					payment_intent: {
						latest_attempt: { payment_line: { text: string } | null };
					};
					previous_attributes: {
						latest_attempt: { payment_line: { text: string } | null };
					};
				};
				object_id: string;
			}>(
				"select data, object_id from events where type = 'payment_intent.updated'",
			);

			expect(before).toHaveLength(0);
			expect(rows).toHaveLength(1);
			expect(stripPrefix(rows[0]!.object_id)).toBe(intentId);
			expect(await receiptOf(intentId)).toBe("TKEVENT001");
			const { data } = rows[0]!;
			expect(Object.keys(data.previous_attributes)).toEqual(["latest_attempt"]);
			expect(data.payment_intent.latest_attempt.payment_line?.text).toContain(
				"TKEVENT001",
			);
			expect(
				data.previous_attributes.latest_attempt.payment_line?.text ?? "",
			).not.toContain("TKEVENT001");
			const payload = JSON.stringify(data);
			expect(payload).not.toContain("provider_metadata");
			expect(payload).not.toContain("provider_receipt_number");
			expect(payload).not.toContain("checkout_request_id");
			expect(payload).not.toContain(PHONE.slice(3));
		});

		test("without a Transaction Status initiator the receipt stays unverified and no query or retry is queued", async () => {
			vi.stubEnv("DARAJA_INITIATOR_NAME", "");
			try {
				const { intentId } = await onTimeSuccessCallback("TKNOINIT01");
				const after = await kit.internalAdapter.findPaymentIntentById(intentId);
				const attempt = (
					await kit.internalAdapter.findLatestPaymentAttempts([intentId])
				).get(addPrefix("payment_intents", intentId));

				expect({
					status: after?.status,
					receipt: await receiptOf(intentId),
					unverified:
						unverifiedStkReceipt(attemptProviderMetadata(attempt))
							?.provider_receipt_number ?? null,
					queries: issuedQueries,
					retries: jobs.filter(
						(job) => job.type === "stk_receipt_verification",
					),
				}).toEqual({
					status: PaymentIntentStatus.SUCCEEDED,
					receipt: null,
					unverified: "TKNOINIT01",
					queries: [],
					retries: [],
				});
			} finally {
				vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			}
		});

		test.each([
			{ name: "no DebitPartyName", change: { DebitPartyName: undefined } },
			{ name: "no completion time", change: { FinalisedTime: undefined } },
			{
				name: "a completion time a month before the prompt",
				change: {
					FinalisedTime: formatDarajaTimestamp(Date.now() - 30 * 86_400_000),
				},
			},
		])(
			"a Transaction Status Result with $name stores nothing",
			async ({ change }) => {
				const { intentId, checkout, merchant } =
					await lateCallbackOnSettledPayment("TKNOPROOF6");
				const parameters = Object.fromEntries(
					Object.entries({
						...completedResult("TKNOPROOF6"),
						...change,
					}).filter(
						(entry): entry is [string, string] => entry[1] !== undefined,
					),
				);
				const outcome = await deliverStatusResult("oc_1", parameters);
				await runQueued(checkout, merchant);

				expect(outcome.matched).toBe(false);
				expect(await receiptOf(intentId)).toBeNull();
			},
		);

		test.each([
			{ form: "07", party: "0733***222 - MWANGI" },
			{ form: "2547", party: "254733***222 - MWANGI" },
		])(
			"a masked DebitPartyName in the $form form that fits the prompt phone confirms the receipt",
			async ({ party }) => {
				const { intentId, checkout, merchant } =
					await lateCallbackOnSettledPayment("TKMASKED07");
				const outcome = await deliverStatusResult("oc_1", {
					...completedResult("TKMASKED07"),
					DebitPartyName: party,
				});
				await runQueued(checkout, merchant);

				expect(outcome.matched).toBe(true);
				expect(await receiptOf(intentId)).toBe("TKMASKED07");
			},
		);

		test("a masked DebitPartyName that does not fit the prompt phone never stores the receipt", async () => {
			const { intentId, checkout, merchant } =
				await lateCallbackOnSettledPayment("TKMASKBAD8");
			const outcome = await deliverStatusResult("oc_1", {
				...completedResult("TKMASKBAD8"),
				DebitPartyName: "0711***999 - OTHER",
			});
			await runQueued(checkout, merchant);

			expect(outcome.matched).toBe(false);
			expect(await receiptOf(intentId)).toBeNull();
		});

		test("a verified receipt that another payment intent already holds is not stored", async () => {
			const first = await seedProcessing("254711000444");
			await kit.pool.query(
				`update payment_intents
				   set status = 'SUCCEEDED', completed_at = now()
				 where id = $1`,
				[first.intentId],
			);
			await kit.pool.query(
				`update payment_attempts
				   set status = 'SUCCEEDED',
				       raw = coalesce(raw, '{}'::jsonb) || '{"provider_receipt_number":"TKHELD0009"}'::jsonb
				 where payment_intent_id = $1`,
				[first.intentId],
			);
			const { intentId, checkout, merchant } =
				await lateCallbackOnSettledPayment("TKHELD0009");
			const outcome = await deliverStatusResult(
				"oc_1",
				completedResult("TKHELD0009"),
			);
			await runQueued(checkout, merchant);

			expect(outcome.matched).toBe(true);
			expect(await receiptOf(intentId)).toBeNull();
		});

		test("a late callback that Transaction Status has not confirmed never claims an unmatched paybill receipt", async () => {
			const receipt = "TKPAYBILL7";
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
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "1000",
			});
			const { intentId } = await lateCallbackOnSettledPayment(receipt);
			const held =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"mpesa",
					receipt,
				);

			expect(held?.payment_intent_id ?? null).toBeNull();
			expect(await receiptOf(intentId)).toBeNull();
		});

		test("a refund asked for before the receipt is confirmed sends no reversal and fails with reversal_receipt_not_found", async () => {
			const { intentId } = await lateCallbackOnSettledPayment("TKREFUND05");
			await kit.pool.query(
				`alter table payment_intents disable trigger senly_guard_payment_intents_update;
				 update payment_intents set completed_at = now() - interval '49 hours' where id = '${intentId}';
				 alter table payment_intents enable always trigger senly_guard_payment_intents_update;`,
			);
			const reverse = vi.fn(async () => ({
				OriginatorConversationID: "oc_reverse",
				ConversationID: "AG_oc_reverse",
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
			}));
			stubDarajaReversal(paymentRegistry, reverse);

			const refundId = await requestRefund(intentId);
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
				reversals: reverse.mock.calls.length,
			}).toEqual({
				status: RefundStatus.FAILED,
				error: "reversal_receipt_not_found",
				reversals: 0,
			});
		});

		test("a refund of a payment captured without an initiator confirms the kept receipt first, then reverses it, even 49 hours later", async () => {
			vi.stubEnv("DARAJA_INITIATOR_NAME", "");
			let captured: { intentId: string; checkout: string; merchant: string };
			try {
				captured = await onTimeSuccessCallback("TKLATEREF1");
			} finally {
				vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			}
			const { intentId, checkout, merchant } = captured;
			await kit.pool.query(
				`alter table payment_intents disable trigger senly_guard_payment_intents_update;
				 update payment_intents set created_at = now() - interval '49 hours 5 minutes', completed_at = now() - interval '49 hours' where id = '${intentId}';
				 alter table payment_intents enable always trigger senly_guard_payment_intents_update;`,
			);
			const reverse = vi.fn(async () => ({
				OriginatorConversationID: "oc_reverse",
				ConversationID: "AG_oc_reverse",
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
			}));
			stubDarajaReversal(paymentRegistry, reverse);
			const refundId = await requestRefund(intentId);
			const initiate = () =>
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
					createPassThroughBreakers(),
					darajaClientFor(checkout, merchant),
				);

			await initiate();
			const waiting = await kit.internalAdapter.findRefundById(refundId);
			expect({
				status: waiting?.status,
				queries: issuedQueries,
				reversals: reverse.mock.calls.length,
			}).toEqual({
				status: RefundStatus.PROCESSING,
				queries: ["TKLATEREF1"],
				reversals: 0,
			});

			await initiate();
			expect(issuedQueries, "a second pass waits without a new query").toEqual([
				"TKLATEREF1",
			]);

			const outcome = await deliverStatusResult("oc_1", {
				...completedResult("TKLATEREF1"),
				FinalisedTime: formatDarajaTimestamp(Date.now() - 49 * 3_600_000),
			});
			await runQueued(checkout, merchant);
			await initiate();

			expect({
				matched: outcome.matched,
				receipt: await receiptOf(intentId),
				reversals: reverse.mock.calls.length,
			}).toEqual({ matched: true, receipt: "TKLATEREF1", reversals: 1 });
		});
	},
);
