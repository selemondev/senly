import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	Currency,
	PaymentIntentStatus,
	PaymentProviders,
	RefundStatus,
} from "@senly/shared";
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
import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import { stripPrefix } from "@/core/db/utils";
import { paymentRegistry } from "@/core/payments/registry";
import { stkReceiptNumber } from "@/core/payments/stk-receipt";
import {
	handlePaymentCallbackDurable,
	handlePaymentStatusCheck,
	handleRefundInitiation,
} from "@/core/queue/workers/worker";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const SAFARICOM_IP = "196.201.214.200";
const PHONE = "254722000111";
const passthrough = createPaymentMiddleware(async () => ({}));
// SAFETY: the routes only call the rate limiter middleware slots.
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type Job = { type: string; data: never };

const statusOf = (error: unknown) => {
	const cause = error instanceof EndpointError ? error.cause : error;
	if (cause instanceof ApiError) return Number(cause.statusCode);
	if (cause instanceof APIError) return cause.statusCode;
	return 500;
};

describe.skipIf(integrationUnavailableReason() !== null)(
	"an STK success callback that arrives while the payment queue is down (real PostgreSQL + Redis)",
	{ timeout: 120_000 },
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let context: PaymentContext;
		let queueDown = false;
		const jobs: Job[] = [];
		const queues = {
			payment: {
				add: async (name: string, data: Job) => {
					if (queueDown) throw new Error("Connection is closed.");
					jobs.push(data);
					return { id: `${name}-${jobs.length}` };
				},
				getJob: async () => null,
			},
		} as unknown as InternalQueues;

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
			// SAFETY: the callback route, payment worker and refund routes read only these context fields.
			context = {
				options: {
					version: DEFAULT_VERSION,
					trustedIpHeaders: ["x-real-ip"],
					redis: ioRedisAdapter({
						client: raw as never,
						keyPrefix: `stk-queue-down-${Date.now()}:`,
					}),
				},
				secret: "stk-queue-down-secret-0123456789abcdef",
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
				requestId: "req_stk_queue_down",
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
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
			queueDown = false;
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		const seedProcessingStk = async () => {
			const checkout = `ws_CO_${randomUUID().slice(0, 12)}`;
			const merchant = `mr_${randomUUID().slice(0, 12)}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `queue-down-${randomUUID()}@example.com`,
				first_name: "Otieno",
				phone_number: `+${PHONE}`,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: `+${PHONE}`,
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			const intentId = stripPrefix(intent.id);
			await kit.pool.query(
				`update payment_intents
				   set status = 'PROCESSING', provider_transaction_id = $2,
				       provider_metadata = $3::jsonb
				 where id = $1`,
				[
					intentId,
					checkout,
					JSON.stringify({
						checkout_request_id: checkout,
						merchant_request_id: merchant,
					}),
				],
			);
			return { intentId, checkout, merchant };
		};

		const deliverSuccessCallback = async (
			checkout: string,
			merchant: string,
			receipt: string,
		) => {
			try {
				await (receiveDarajaCallback() as DirectEndpoint)({
					context,
					body: {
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
					},
					request: new Request(
						"https://merchant.example.com/payment_intents/callback",
						{ method: "POST", headers: { "x-real-ip": SAFARICOM_IP } },
					),
				});
				return 200;
			} catch (error) {
				return statusOf(error);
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
					provider: PaymentProviders.DARAJA,
					provider_account_id: "600000",
					provider_transaction_id: checkout,
					attempt: 1,
					max_attempts: 3,
				},
				context,
				kit.internalAdapter,
				queues,
				createProviderCircuitBreakers(),
				() =>
					({
						stkQuery: async () => ({
							ResponseCode: "0",
							ResponseDescription:
								"The service request has been accepted successfully",
							MerchantRequestID: merchant,
							CheckoutRequestID: checkout,
							ResultCode: "0",
							ResultDesc: "The service request is processed successfully.",
						}),
					}) as never,
			);
			for (const job of jobs.splice(0)) {
				if (job.type !== "callback") continue;
				await handlePaymentCallbackDurable(
					job.data,
					context,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
				);
			}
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
			expect(stkReceiptNumber(settled!)).toBe(receipt);
		});

		test("a refund for a payment whose success callback met a down queue sends a reversal for the callback's receipt", async () => {
			const { intentId, checkout, merchant } = await seedProcessingStk();
			const receipt = `TK${randomUUID().slice(0, 8).toUpperCase()}`;
			queueDown = true;
			await deliverSuccessCallback(checkout, merchant, receipt);
			queueDown = false;
			await settleThroughStatusQuery(intentId, checkout, merchant);
			await kit.pool.query(
				`alter table payment_intents disable trigger senly_guard_payment_intents_update;
				 update payment_intents set completed_at = now() - interval '49 hours' where id = '${intentId}';
				 alter table payment_intents enable always trigger senly_guard_payment_intents_update;`,
			);
			const reverse = vi.fn(
				async (_request: { providerTransactionId: string }) => {
					const originator = `oc_${randomUUID()}`;
					return {
						accepted: true,
						originatorConversationId: originator,
						conversationId: `AG_${originator}`,
						raw: { ResponseCode: "0" },
					};
				},
			);
			// SAFETY: the refund worker reads only reverse from the resolved provider.
			vi.spyOn(paymentRegistry, "assertSupports").mockReturnValue({
				reverse,
			} as never);

			const created = (await (createRefund(rateLimiters) as DirectEndpoint)({
				body: { payment_intent_id: `pi_${intentId}`, amount: 1_000 },
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": randomUUID() },
				}),
				asResponse: true,
			})) as Response;
			const createdBody: { id: string } = await created.json();
			const refundId = createdBody.id;
			await (processRefund(rateLimiters) as DirectEndpoint)({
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
					provider: PaymentProviders.DARAJA,
					provider_account_id: "600000",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
				{
					darajaFn: { fire: async (fn: () => Promise<unknown>) => fn() },
				} as never,
				{} as never,
			);
			const refund = await kit.internalAdapter.findRefundById(refundId);

			expect({
				status: refund?.status,
				error: refund?.last_error?.code ?? null,
				reversedReceipts: reverse.mock.calls.map(
					([request]) => request.providerTransactionId,
				),
			}).toEqual({
				status: RefundStatus.PROCESSING,
				error: null,
				reversedReceipts: [receipt],
			});
		});
	},
);
