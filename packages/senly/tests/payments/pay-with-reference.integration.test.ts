import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Currency } from "@senly/shared";
import { Redis } from "ioredis";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	confirmPaymentIntent,
	receiveDarajaCallback,
} from "@/core/api/routes/payment-intents/index";
import { receiveDarajaC2BConfirmation } from "@/core/api/routes/providers/daraja-c2b";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { stripPrefix } from "@/core/db/utils";
import {
	issueTransactionStatusQuery,
	protectC2BConfirmation,
} from "@/core/providers/daraja/status-query";
import type { C2BCallbackBody } from "@/core/providers/daraja/types";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	type PaymentIntentResponse,
	paymentIntentResponseSchema,
	type PaymentIntentConfirmRequest,
} from "@/core/schemas";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters, RedisClient } from "@/core/types/redis";
import { createPaybillRegistry, NO_CANCEL } from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();
const SAFARICOM_IP = "196.201.214.200";
const PAYBILL = "600000";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

describe.skipIf(skip !== null)(
	"confirming an M-PESA intent without a phone returns paybill instructions matched by reference (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let redisClient: RedisClient;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			stubDarajaCollectEnv(PAYBILL);
			vi.stubEnv("DARAJA_PULL_NOMINATED_NUMBER", "");
			vi.stubEnv("DARAJA_INITIATOR_NAME", "senly-initiator");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "encrypted-credential");
			[kit, redis] = await Promise.all([
				createTestDatabase(),
				createTestRedis(),
			]);
			raw = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await raw.connect();
			queues = createQueues({
				connection: redis.connection,
				prefix: `pay-with-reference-${process.pid}`,
			});
			redisClient = ioRedisAdapter({
				client: raw,
				keyPrefix: `pay-with-reference-${Date.now()}:`,
			});
			const registry = createPaybillRegistry(PAYBILL);
			context = partialFake<PaymentContext>({
				options: {
					version: "2026-11-26",
					trustedIpHeaders: ["x-real-ip"],
					redis: redisClient,
				},
				secret: "pay-with-reference-instance-secret-0123",
				dunning: DEFAULT_DUNNING_CONFIG,
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: createInternalAdapter(kit.adapter, {
					instanceSecret: "pg-harness-instance-secret-0123456789abcdef",
					paymentRegistry: () => registry,
				}),
				internalQueues: queues,
				paymentRegistry: registry,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 180_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			raw?.disconnect();
			await Promise.allSettled([kit?.teardown(), redis?.teardown()]);
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		let seq = 0;
		const seedIntent = async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `pay-ref-${seq}@example.com`,
				first_name: "Wanjiru",
			});
			return kit.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				customer_id: customer.id,
				provider: "DARAJA",
			});
		};

		const confirm = async (
			intentId: string,
			body: PaymentIntentConfirmRequest,
		): Promise<PaymentIntentResponse> => {
			seq += 1;
			const response = await confirmPaymentIntent(rateLimiters)({
				params: { id: intentId },
				query: {},
				body,
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": `confirm-${seq}` },
				}),
				asResponse: true,
			});
			expect(response.status).toBe(200);
			return paymentIntentResponseSchema.parse(await response.json());
		};

		const queuedJobs = async () =>
			(await queues.payment.getJobs(["waiting", "delayed", "prioritized"])).map(
				(job) => job.name,
			);

		const callbackRequest = (path: string, json: string) =>
			new Request(`https://merchant.example.com${path}`, {
				method: "POST",
				headers: { "x-real-ip": SAFARICOM_IP },
				body: json,
			});

		const payPaybill = async (
			transId: string,
			billRef: string,
			shillings: number,
		) => {
			const body: C2BCallbackBody = {
				TransactionType: "Pay Bill",
				TransID: transId,
				TransTime: "20261128120000",
				TransAmount: String(shillings),
				BusinessShortCode: PAYBILL,
				BillRefNumber: billRef,
				InvoiceNumber: "",
				OrgAccountBalance: "",
				ThirdPartyTransID: "",
				MSISDN: "254700000001",
				FirstName: "Wanjiru",
				MiddleName: "",
				LastName: "",
			};
			await receiveDarajaC2BConfirmation()({
				context,
				request: callbackRequest(
					"/providers/daraja/c2b/confirmation",
					JSON.stringify(body),
				),
			});
			const originator = `oc_${transId}`;
			await issueTransactionStatusQuery(
				{
					transactionStatusQuery: async () => ({
						OriginatorConversationID: originator,
						ConversationID: "AG_ack",
						ResponseCode: "0",
						ResponseDescription: "Accept the service request successfully.",
					}),
				},
				redisClient,
				{ transaction_id: transId },
				{
					...NO_CANCEL,
					c2bConfirmation: protectC2BConfirmation(body, context.secret),
				},
			);
			await receiveDarajaCallback()({
				context,
				request: callbackRequest(
					"/payment_intents/callback",
					JSON.stringify({
						Result: {
							ConversationID: `AG_${originator}`,
							OriginatorConversationID: originator,
							ResultCode: 0,
							ResultDesc: "The service request is processed successfully.",
							ResultType: 0,
							TransactionID: transId,
							ResultParameters: {
								ResultParameter: [
									{ Key: "ReceiptNo", Value: transId },
									{ Key: "TransactionStatus", Value: "Completed" },
									{ Key: "Amount", Value: String(shillings) },
									{
										Key: "CreditPartyName",
										Value: `${PAYBILL} - Senly Test Ltd`,
									},
									{ Key: "DebitPartyName", Value: "254700000001 - Wanjiru" },
								],
							},
						},
					}),
				),
			});
		};

		const ledger = async (intentId: string) => {
			const { rows } = await kit.pool.query<{
				intent: string;
				attempt: string;
				receipts: number;
				transactions: number;
			}>(
				`select
				   (select status from payment_intents where id = $1) as intent,
				   (select status from payment_attempts where payment_intent_id = $1
				      order by created_at desc limit 1) as attempt,
				   (select count(*)::int from payment_receipts) as receipts,
				   (select count(*)::int from transactions) as transactions`,
				[stripPrefix(intentId)],
			);
			return rows[0]!;
		};

		const receipt = async (transId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				review_reason: string | null;
				review_events: number;
			}>(
				`select status, review_reason,
				   (select count(*)::int from events
				      where type = 'payment_receipt.needs_review') as review_events
				 from payment_receipts where provider_transaction_id = $1`,
				[transId],
			);
			return rows[0] ?? null;
		};

		test("confirm without a phone returns pay_with_reference for the paybill and queues no STK prompt", async () => {
			const intent = await seedIntent();
			const confirmed = await confirm(intent.id, {
				payment_method: { type: "mobile_money", network: "mpesa" },
			});
			const createdAt = confirmed.latest_attempt!.created_at;

			expect({
				status: confirmed.status,
				flow: confirmed.latest_attempt?.flow,
				payer: confirmed.latest_attempt?.payer,
				next_action: confirmed.next_action,
				expiresAfter: (confirmed.next_action?.expires_at ?? 0) - createdAt,
				jobs: await queuedJobs(),
			}).toEqual({
				status: "PROCESSING",
				flow: "PAYER_TRANSFER",
				payer: null,
				next_action: {
					type: "pay_with_reference",
					network: "mpesa",
					account: PAYBILL,
					reference: expect.stringMatching(/^[A-HJ-NP-Z2-9]{8}$/),
					amount: 10_000,
					currency: "KES",
					expires_at: expect.any(Number),
				},
				expiresAfter: 900,
				jobs: ["payment:attempt_expire"],
			});
		});

		test("a paybill payment with the reference and the exact amount settles the attempt once, replay included", async () => {
			const intent = await seedIntent();
			const confirmed = await confirm(intent.id, {});
			const nextAction = confirmed.next_action;
			if (nextAction?.type !== "pay_with_reference") {
				throw new Error("expected pay_with_reference");
			}

			await payPaybill("QKREF00001", nextAction.reference.toLowerCase(), 100);
			const first = await ledger(intent.id);
			await payPaybill("QKREF00001", nextAction.reference.toLowerCase(), 100);

			expect({ first, replay: await ledger(intent.id) }).toEqual({
				first: {
					intent: "SUCCEEDED",
					attempt: "SUCCEEDED",
					receipts: 1,
					transactions: 1,
				},
				replay: {
					intent: "SUCCEEDED",
					attempt: "SUCCEEDED",
					receipts: 1,
					transactions: 1,
				},
			});
		});

		test("a paybill payment with the reference and the wrong amount goes to review and leaves the intent unpaid", async () => {
			const intent = await seedIntent();
			const confirmed = await confirm(intent.id, {
				payment_method: { type: "mobile_money", network: "mpesa" },
			});
			const nextAction = confirmed.next_action;
			if (nextAction?.type !== "pay_with_reference") {
				throw new Error("expected pay_with_reference");
			}

			await payPaybill("QKREF00002", nextAction.reference, 90);

			expect({
				receipt: await receipt("QKREF00002"),
				ledger: await ledger(intent.id),
			}).toEqual({
				receipt: {
					status: "NEEDS_REVIEW",
					review_reason: "amount_mismatch",
					review_events: 1,
				},
				ledger: {
					intent: "PROCESSING",
					attempt: "STARTED",
					receipts: 1,
					transactions: 0,
				},
			});
		});

		test("confirm with a phone still sends an STK prompt", async () => {
			const intent = await seedIntent();
			const confirmed = await confirm(intent.id, {
				payment_method: {
					type: "mobile_money",
					network: "mpesa",
					phone: "+254712345678",
				},
			});

			expect({
				flow: confirmed.latest_attempt?.flow,
				type: confirmed.next_action?.type,
				jobs: await queuedJobs(),
			}).toEqual({
				flow: "PUSH_PROMPT",
				type: "approve_on_phone",
				jobs: ["payment:attempt_send"],
			});
		});
	},
);
