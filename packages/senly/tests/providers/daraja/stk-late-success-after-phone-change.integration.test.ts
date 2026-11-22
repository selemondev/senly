import { Currency, PaymentIntentStatus, PaymentProviders } from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
	setDefaultTimeout,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { updatePaymentIntent } from "@/core/api/routes/payment-intents/index";
import { stripPrefix } from "@/core/db/utils";
import { promptPhoneNumbers } from "@/core/payments/initiation-attempt";
import { processStkCallback } from "@/core/providers/daraja/process";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handlePaymentCallbackDurable,
	handlePaymentStatusCheck,
} from "@/core/queue/workers/worker";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();

const PROMPTED_PHONE = "+254712345678";
const NEW_PHONE = "+254722000111";

describe.skipIf(skip !== null)(
	"late STK success after the payment intent's phone changes (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;
		const warnings: string[] = [];

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "600000");
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-phone-change-${Math.trunc(process.hrtime()[1]).toString(36)}`,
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
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				requestId: "req_phone_change",
				logger: {
					debug: () => {},
					info: () => {},
					warn: (message: string) => warnings.push(message),
					error: (message: Error | string) => warnings.push(String(message)),
				},
			} as unknown as PaymentContext;
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		const passthrough = createPaymentMiddleware(async () => ({}));
		const rateLimiters = {
			read: passthrough,
			create: passthrough,
			update: passthrough,
			delete: passthrough,
		} as unknown as RateLimiters;
		const routeContext = () =>
			({
				...context,
				secret: "whsec_test",
				options: {
					...context.options,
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
			}) as unknown as PaymentContext;
		const callRoute = (endpoint: unknown, input: Record<string, unknown>) =>
			(endpoint as (input: Record<string, unknown>) => Promise<unknown>)({
				context: routeContext(),
				...input,
			}).then(
				(value) => ({ ok: true as const, value }),
				(error: unknown) => ({ ok: false as const, error }),
			);

		const breakers = {
			darajaFn: { fire: async (fn: () => Promise<unknown>) => fn() },
		} as never;
		const daraja = () =>
			({
				stkQuery: async ({
					checkout_request_id,
				}: {
					checkout_request_id: string;
				}) => ({
					ResponseCode: "0",
					ResponseDescription: "accepted",
					MerchantRequestID: "mr_late",
					CheckoutRequestID: checkout_request_id,
					ResultCode: checkout_request_id === "ws_CO_cur" ? "1032" : "0",
					ResultDesc:
						checkout_request_id === "ws_CO_cur"
							? "Request cancelled by user."
							: "The service request is processed successfully.",
				}),
			}) as never;

		test("a late success from the phone the prompt went to settles the payment after the merchant changed the intent's phone", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `phone-change-${Date.now()}@example.com`,
				first_name: "Wanjiru",
				phone_number: PROMPTED_PHONE,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1000,
				currency: Currency.KES,
				phone_number: PROMPTED_PHONE,
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			await kit.pool.query(
				`update payment_intents
				   set status = 'FAILED', provider_transaction_id = 'ws_CO_late',
				       provider_metadata = $2::jsonb
				 where id = $1`,
				[
					stripPrefix(intent.id),
					JSON.stringify({
						merchant_request_id: "mr_late",
						checkout_request_id: "ws_CO_late",
						prompt_sent_at: new Date().toISOString(),
					}),
				],
			);

			const edit = await callRoute(updatePaymentIntent(rateLimiters), {
				params: { id: intent.id },
				body: { phone_number: NEW_PHONE },
			});
			expect(edit.ok, "PATCH accepts a new phone on a FAILED intent").toBe(
				true,
			);

			await processStkCallback(
				{
					internalAdapter: kit.internalAdapter,
					internalQueues: queues,
					options: {},
					logger: context.logger,
				} as never,
				{
					Body: {
						stkCallback: {
							MerchantRequestID: "mr_late",
							CheckoutRequestID: "ws_CO_late",
							ResultCode: 0,
							ResultDesc: "The service request is processed successfully.",
							CallbackMetadata: {
								Item: [
									{ Name: "Amount", Value: 10 },
									{ Name: "MpesaReceiptNumber", Value: "TK1LATE001" },
									{ Name: "TransactionDate", Value: 20261109120000 },
									{ Name: "PhoneNumber", Value: 254712345678 },
								],
							},
						},
					},
				},
			);

			const jobs = (
				await queues.payment.getJobs(["waiting", "delayed", "prioritized"])
			).filter((job) => job?.data.type === "callback");
			expect(jobs).toHaveLength(1);
			for (const job of jobs) {
				await handlePaymentCallbackDurable(
					job!.data.data,
					context,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
					{ queues, breakers, darajaClientFor: daraja },
				);
			}

			const after = await kit.internalAdapter.findPaymentIntentById(intent.id);
			expect(after?.status, warnings.join(" | ")).toBe(
				PaymentIntentStatus.SUCCEEDED,
			);
		});

		const lateCallbackBody = (phone: number) => ({
			Body: {
				stkCallback: {
					MerchantRequestID: "mr_late",
					CheckoutRequestID: "ws_CO_late",
					ResultCode: 0,
					ResultDesc: "The service request is processed successfully.",
					CallbackMetadata: {
						Item: [
							{ Name: "Amount", Value: 10 },
							{ Name: "MpesaReceiptNumber", Value: "TK1LATE002" },
							{ Name: "TransactionDate", Value: 20261109120000 },
							{ Name: "PhoneNumber", Value: phone },
						],
					},
				},
			},
		});

		test("a late success from a third phone on the old CheckoutRequestID is refused as a phone mismatch", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `third-phone-${Date.now()}@example.com`,
				first_name: "Wanjiru",
				phone_number: PROMPTED_PHONE,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1000,
				currency: Currency.KES,
				phone_number: PROMPTED_PHONE,
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			await kit.pool.query(
				`update payment_intents
				   set status = 'FAILED', provider_transaction_id = 'ws_CO_late',
				       provider_metadata = $2::jsonb
				 where id = $1`,
				[
					stripPrefix(intent.id),
					JSON.stringify({
						merchant_request_id: "mr_late",
						checkout_request_id: "ws_CO_late",
						prompt_sent_at: new Date().toISOString(),
					}),
				],
			);
			await callRoute(updatePaymentIntent(rateLimiters), {
				params: { id: intent.id },
				body: { phone_number: NEW_PHONE },
			});

			await processStkCallback(
				{
					internalAdapter: kit.internalAdapter,
					internalQueues: queues,
					options: {},
					logger: context.logger,
				} as never,
				lateCallbackBody(254733999000),
			);
			const jobs = (
				await queues.payment.getJobs(["waiting", "delayed", "prioritized"])
			).filter((job) => job?.data.type === "callback");
			for (const job of jobs) {
				await handlePaymentCallbackDurable(
					job!.data.data,
					context,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
					{ queues, breakers, darajaClientFor: daraja },
				);
			}

			const after = await kit.internalAdapter.findPaymentIntentById(intent.id);
			expect(after?.status).toBe(PaymentIntentStatus.FAILED);
		});

		test("a status check stores the phone the push went to, not the intent's current phone", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `push-phone-${Date.now()}@example.com`,
				first_name: "Wanjiru",
				phone_number: PROMPTED_PHONE,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1000,
				currency: Currency.KES,
				phone_number: NEW_PHONE,
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			await kit.pool.query(
				`update payment_intents
				   set status = 'PROCESSING', provider_metadata = $2::jsonb
				 where id = $1`,
				[
					stripPrefix(intent.id),
					JSON.stringify({
						initiation_attempt: "a1",
						initiation_sent_attempt: "a1",
						initiation_sent_at: new Date().toISOString(),
						initiation_outcome: "unknown",
					}),
				],
			);

			await handlePaymentStatusCheck(
				{
					payment_intent_id: stripPrefix(intent.id),
					provider: PaymentProviders.DARAJA,
					provider_account_id: "600000",
					provider_transaction_id: "ws_CO_pushed",
					merchant_request_id: "mr_pushed",
					initiation_attempt: "a1",
					phone_number: PROMPTED_PHONE,
					attempt: 1,
					max_attempts: 3,
				},
				context,
				kit.internalAdapter,
				queues,
				breakers,
				() =>
					({
						stkQuery: async () => ({
							ResponseCode: "0",
							ResponseDescription: "accepted",
							MerchantRequestID: "mr_pushed",
							CheckoutRequestID: "ws_CO_pushed",
							ResultCode: "1037",
							ResultDesc: "DS timeout",
						}),
					}) as never,
			);

			const after = await kit.internalAdapter.findPaymentIntentById(intent.id);
			expect(after && promptPhoneNumbers(after)).toEqual({
				ws_CO_pushed: PROMPTED_PHONE,
			});
		});

		test("a late success on an earlier prompt keeps that prompt's phone on its attempt row", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `earlier-prompt-${Date.now()}@example.com`,
				first_name: "Wanjiru",
				phone_number: NEW_PHONE,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1000,
				currency: Currency.KES,
				phone_number: NEW_PHONE,
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			await kit.pool.query(
				`update payment_intents
				   set status = 'FAILED', provider_transaction_id = 'ws_CO_new',
				       provider_metadata = $2::jsonb
				 where id = $1`,
				[
					stripPrefix(intent.id),
					JSON.stringify({
						merchant_request_id: "mr_new",
						checkout_request_id: "ws_CO_new",
						prompt_sent_at: new Date().toISOString(),
						earlier_checkout_request_ids: ["ws_CO_old"],
						prompt_phone_numbers: {
							ws_CO_old: PROMPTED_PHONE,
							ws_CO_new: NEW_PHONE,
						},
					}),
				],
			);

			await processStkCallback(context, {
				Body: {
					stkCallback: {
						MerchantRequestID: "mr_old",
						CheckoutRequestID: "ws_CO_old",
						ResultCode: 0,
						ResultDesc: "The service request is processed successfully.",
						CallbackMetadata: {
							Item: [
								{ Name: "Amount", Value: 10 },
								{ Name: "MpesaReceiptNumber", Value: "TK1EARLY01" },
								{ Name: "TransactionDate", Value: 20261109120000 },
								{ Name: "PhoneNumber", Value: 254712345678 },
							],
						},
					},
				},
			});
			const jobs = (
				await queues.payment.getJobs(["waiting", "delayed", "prioritized"])
			).filter(
				(job) =>
					job?.data.type === "callback" &&
					job.data.data.provider_transaction_id === "ws_CO_old",
			);
			expect(jobs).toHaveLength(1);
			await handlePaymentCallbackDurable(
				jobs[0]!.data.data,
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
				{ queues, breakers, darajaClientFor: daraja },
			);

			const after = await kit.internalAdapter.findPaymentIntentById(intent.id);
			expect(after?.status, warnings.join(" | ")).toBe(
				PaymentIntentStatus.SUCCEEDED,
			);
			const rows = await kit.internalAdapter.listPaymentAttemptsForIntent(
				stripPrefix(intent.id),
			);
			expect(
				rows
					.filter((row) => row.provider_reference === "ws_CO_old")
					.map((row) => [row.status, row.payer_identifier]),
			).toEqual([["SUCCEEDED", PROMPTED_PHONE]]);
		});

		interface StkCallbackFixture {
			MerchantRequestID: string;
			CheckoutRequestID: string;
			ResultCode: number;
			ResultDesc: string;
			CallbackMetadata?: { Item: { Name: string; Value: number | string }[] };
		}

		const runCallback = async (
			checkoutRequestId: string,
			merchantRequestId: string,
			resultCode: number,
		) => {
			const stkCallback: StkCallbackFixture = {
				MerchantRequestID: merchantRequestId,
				CheckoutRequestID: checkoutRequestId,
				ResultCode: resultCode,
				ResultDesc: resultCode === 0 ? "Processed." : "Cancelled.",
			};
			if (resultCode === 0) {
				stkCallback.CallbackMetadata = {
					Item: [
						{ Name: "Amount", Value: 10 },
						{ Name: "MpesaReceiptNumber", Value: "TK1FAILED1" },
						{ Name: "TransactionDate", Value: 20261109120000 },
						{ Name: "PhoneNumber", Value: 254712345678 },
					],
				};
			}
			await processStkCallback(context, { Body: { stkCallback } });
			const jobs = (
				await queues.payment.getJobs(["waiting", "delayed", "prioritized"])
			).filter(
				(job) =>
					job?.data.type === "callback" &&
					job.data.data.provider_transaction_id === checkoutRequestId,
			);
			for (const job of jobs) {
				await handlePaymentCallbackDurable(
					job!.data.data,
					context,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
					{ queues, breakers, darajaClientFor: daraja },
				);
				await job!.remove();
			}
			return jobs.length;
		};

		test("a failed prompt keeps the earlier prompts so a late success on one still settles the payment", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `failed-then-earlier-${Date.now()}@example.com`,
				first_name: "Wanjiru",
				phone_number: PROMPTED_PHONE,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1000,
				currency: Currency.KES,
				phone_number: PROMPTED_PHONE,
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			await kit.pool.query(
				`update payment_intents
				   set status = 'PROCESSING', provider_transaction_id = 'ws_CO_cur',
				       provider_metadata = $2::jsonb
				 where id = $1`,
				[
					stripPrefix(intent.id),
					JSON.stringify({
						merchant_request_id: "mr_cur",
						checkout_request_id: "ws_CO_cur",
						prompt_sent_at: new Date().toISOString(),
						earlier_checkout_request_ids: ["ws_CO_prev"],
						prompt_phone_numbers: {
							ws_CO_prev: PROMPTED_PHONE,
							ws_CO_cur: PROMPTED_PHONE,
						},
					}),
				],
			);

			expect(await runCallback("ws_CO_cur", "mr_cur", 1032)).toBe(1);
			const failed = await kit.internalAdapter.findPaymentIntentById(intent.id);
			expect(failed?.status, warnings.join(" | ")).toBe(
				PaymentIntentStatus.FAILED,
			);
			expect(failed?.provider_metadata).toMatchObject({
				earlier_checkout_request_ids: ["ws_CO_prev"],
			});

			expect(await runCallback("ws_CO_prev", "mr_prev", 0)).toBe(1);
			const after = await kit.internalAdapter.findPaymentIntentById(intent.id);
			expect(after?.status, warnings.join(" | ")).toBe(
				PaymentIntentStatus.SUCCEEDED,
			);
		});
	},
);
