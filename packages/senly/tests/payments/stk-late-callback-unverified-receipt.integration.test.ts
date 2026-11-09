import { randomUUID } from "node:crypto";

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Currency, PaymentIntentStatus, PaymentProviders } from "@senly/shared";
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

import { receiveDarajaCallback } from "@/core/api/routes/payment-intents/index";
import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import { stripPrefix } from "@/core/db/utils";
import { stkReceiptNumber } from "@/core/payments/stk-receipt";
import {
	handlePaymentCallbackDurable,
	handlePaymentStatusCheck,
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

const SAFARICOM_IP = "196.201.214.200";
const PHONE = "254733000222";

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;
type Job = { type: string; data: never };

describe.skipIf(integrationUnavailableReason() !== null)(
	"a success callback for an STK payment a status query already settled (real PostgreSQL + Redis)",
	{ timeout: 120_000 },
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let context: PaymentContext;
		const jobs: Job[] = [];
		const queues = {
			payment: {
				add: async (name: string, data: Job) => {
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
			// SAFETY: the callback route and payment worker read only these context fields.
			context = {
				options: {
					version: DEFAULT_VERSION,
					trustedIpHeaders: ["x-real-ip"],
					redis: ioRedisAdapter({
						client: raw as never,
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
		});

		test("a success callback for a payment settled by status query does not store its MpesaReceiptNumber before M-PESA confirms that receipt", async () => {
			const checkout = `ws_CO_${randomUUID().slice(0, 12)}`;
			const merchant = `mr_${randomUUID().slice(0, 12)}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `late-receipt-${randomUUID()}@example.com`,
				first_name: "Mwangi",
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
			const stkQuery = vi.fn(async () => ({
				ResponseCode: "0",
				ResponseDescription:
					"The service request has been accepted successfully",
				MerchantRequestID: merchant,
				CheckoutRequestID: checkout,
				ResultCode: "0",
				ResultDesc: "The service request is processed successfully.",
			}));
			const darajaClientFor = () => ({ stkQuery }) as never;
			const breakers = createProviderCircuitBreakers();
			const runQueued = async () => {
				for (const job of jobs.splice(0)) {
					if (job.type !== "callback") continue;
					await handlePaymentCallbackDurable(
						job.data,
						context,
						kit.internalAdapter,
						kit.adapter,
						DEFAULT_VERSION,
						{ queues, breakers, darajaClientFor },
					);
				}
			};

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
				breakers,
				darajaClientFor,
			);
			await runQueued();
			const settled = await kit.internalAdapter.findPaymentIntentById(intentId);

			const unconfirmedReceipt = "TKUNCONF01";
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
									{ Name: "MpesaReceiptNumber", Value: unconfirmedReceipt },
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
			await runQueued();
			const after = await kit.internalAdapter.findPaymentIntentById(intentId);

			expect(
				{
					settledStatus: settled?.status,
					settledReceipt: stkReceiptNumber(settled!),
				},
				"the callback reached a payment the status query settled without a receipt",
			).toEqual({
				settledStatus: PaymentIntentStatus.SUCCEEDED,
				settledReceipt: null,
			});
			expect(stkReceiptNumber(after!)).toBeNull();
		});
	},
);
