import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	CheckoutSessionMode,
	CollectionMethod,
	Currency,
	Price,
	Product,
} from "@senly/shared";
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
import * as z from "zod";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createCheckoutSession,
	payCheckoutSessionByPublicToken,
} from "@/core/api/routes/checkout-sessions/index";
import { initiatePaymentByToken } from "@/core/api/routes/pay";
import {
	confirmPaymentIntent,
	receiveDarajaCallback,
} from "@/core/api/routes/payment-intents/index";
import {
	receiveDarajaC2BConfirmation,
	recoverPulledC2BTransaction,
} from "@/core/api/routes/providers/daraja-c2b";
import * as settlePaidCheckout from "@/core/checkout/settle-paid-checkout";
import { creditBalance } from "@/core/customer-balance";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { networkCurrency } from "@/core/payments/contract";
import { paymentErrorForOwner } from "@/core/payments/provider-errors";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { sweepWindowStreamPull } from "@/core/payments/pull-sweeper";
import { processC2BValidation } from "@/core/providers/daraja/process";
import {
	issueTransactionStatusQuery,
	protectC2BConfirmation,
} from "@/core/providers/daraja/status-query";
import { formatDarajaPullWindowDate } from "@/core/providers/daraja/time";
import type {
	C2BCallbackBody,
	PullTransactionsRequest,
	PullTransactionsResponse,
} from "@/core/providers/daraja/types";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	failAttemptAndIntent,
	handleAttemptExpire,
} from "@/core/queue/workers/neutral-payment-jobs";
import {
	buyerAttemptViewSchema,
	type PaymentIntentResponse,
	paymentIntentResponseSchema,
	type PaymentIntentConfirmRequest,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type {
	GenericEndpointContext,
	PaymentContext,
} from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters, RedisClient } from "@/core/types/redis";
import {
	createPaybillRegistry,
	createTestDarajaAdapter,
	NO_CANCEL,
	TEST_DARAJA_SETTINGS,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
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
const PAYER_PHONE = "254700000001";
const INSTANCE_SECRET = "pg-harness-instance-secret-0123456789abcdef";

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
		let pullContext: PaymentContext;
		let pullRegistry: ProviderRegistry;
		let pullRows: (
			request: PullTransactionsRequest,
		) => PullTransactionsResponse = () => emptyPullResponse();

		const contextFor = (registry: ProviderRegistry) =>
			partialFake<PaymentContext>({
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
					instanceSecret: INSTANCE_SECRET,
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
			context = contextFor(createPaybillRegistry(PAYBILL));
			pullRegistry = new ProviderRegistry(null, {
				settings: { retries: 1, retryBaseDelayMs: 1, retryMaxDelayMs: 5 },
			}).register(
				createTestDarajaAdapter(
					{ pullTransactions: async (request) => pullRows(request) },
					{
						...TEST_DARAJA_SETTINGS,
						collect: {
							...TEST_DARAJA_SETTINGS.collect,
							businessShortCode: PAYBILL,
						},
						pull: { nominatedNumber: "254700000099", lookbackHours: 2 },
					},
				),
			);
			pullContext = contextFor(pullRegistry);
		}, 180_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			pullRegistry?.shutdown();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			raw?.disconnect();
			await Promise.allSettled([kit?.teardown(), redis?.teardown()]);
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
			pullRows = () => emptyPullResponse();
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		const emptyPullResponse = (): PullTransactionsResponse => ({
			ResponseRefID: "pull-empty",
			ResponseCode: "1001",
			ResponseMessage: "No transactions",
			Response: "[[]]",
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

		const detectPaybill = async (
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
			return body;
		};

		const payPaybill = async (
			transId: string,
			billRef: string,
			shillings: number,
		) => {
			const body = await detectPaybill(transId, billRef, shillings);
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
			const confirmStartedAt = Math.floor(Date.now() / 1000);
			const confirmed = await confirm(intent.id, {
				payment_method: { type: "mobile_money", network: "mpesa" },
			});
			const confirmEndedAt = Math.ceil(Date.now() / 1000);
			const expiresAt = confirmed.next_action?.expires_at ?? 0;

			expect({
				status: confirmed.status,
				flow: confirmed.latest_attempt?.flow,
				payer: confirmed.latest_attempt?.payer,
				next_action: confirmed.next_action,
				expiresWithinWindow:
					expiresAt >= confirmStartedAt + 900 &&
					expiresAt <= confirmEndedAt + 900,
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
				expiresWithinWindow: true,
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

		const callEndpoint = async (
			endpoint: DirectEndpoint,
			input: { body: unknown; params?: unknown; context: PaymentContext },
			key: string,
		) => {
			// SAFETY: asResponse makes a better-call endpoint resolve to the Response it built.
			const response = (await endpoint({
				...input,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": key },
				}),
				asResponse: true,
			})) as Response;
			const json: unknown = await response.json();
			return { status: response.status, json };
		};

		const seedCheckoutSession = async (target: PaymentContext) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `pay-ref-checkout-${seq}@example.com`,
				first_name: "Wanjiru",
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Course ${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 10_000,
					currency: Currency.KES,
					type: Price.ONE_TIME,
				}),
			);
			const created = await callEndpoint(
				// SAFETY: better-call endpoints accept a direct { body, context, request } object in tests.
				createCheckoutSession(rateLimiters) as DirectEndpoint,
				{
					body: {
						mode: CheckoutSessionMode.PAYMENT,
						customer_id: customer.id,
						success_url: "/billing/success",
						cancel_url: "/billing/cancel",
						line_items: [{ price_id: price.id, quantity: 1 }],
						checkout: { base_url: "https://shop.example.com" },
					},
					context: target,
				},
				`checkout-setup-${seq}`,
			);
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			const sessionId = z.object({ id: z.string() }).parse(created.json).id;
			const { rows } = await kit.pool.query<{ public_token: string }>(
				"select public_token from checkout_sessions where id = $1",
				[stripPrefix(sessionId)],
			);
			return { sessionId, token: rows[0]!.public_token };
		};

		const payCheckoutByPaybill = async (
			target: PaymentContext,
			token: string,
		) => {
			seq += 1;
			const paid = await callEndpoint(
				// SAFETY: better-call endpoints accept a direct { body, params, context, request } object in tests.
				payCheckoutSessionByPublicToken(rateLimiters) as DirectEndpoint,
				{
					params: { token },
					body: { payment_method: { type: "mobile_money", network: "mpesa" } },
					context: target,
				},
				`checkout-pay-${seq}`,
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);
			const view = z
				.object({ payment_attempt: buyerAttemptViewSchema })
				.parse(paid.json).payment_attempt;
			if (view.type !== "mobile_money" || view.pay_with_reference === null) {
				throw new Error("expected paybill instructions");
			}
			return view.pay_with_reference;
		};

		const sessionLedger = async (sessionId: string) => {
			const { rows } = await kit.pool.query<{
				session: string;
				intent: string;
				attempt: string;
				receipts: number;
				transactions: number;
			}>(
				`select
				   s.status as session,
				   (select status from payment_intents where id = s.payment_intent_id) as intent,
				   (select status from payment_attempts
				      where payment_intent_id = s.payment_intent_id
				      order by created_at desc limit 1) as attempt,
				   (select count(*)::int from payment_receipts) as receipts,
				   (select count(*)::int from transactions) as transactions
				 from checkout_sessions s where s.id = $1`,
				[stripPrefix(sessionId)],
			);
			return rows[0]!;
		};

		test("Checkout without a phone shows the paybill instructions, repeats them on a second click, and a C2B payment completes the session once", async () => {
			const { sessionId, token } = await seedCheckoutSession(context);

			const instructions = await payCheckoutByPaybill(context, token);
			const again = await payCheckoutByPaybill(context, token);
			const jobs = await queuedJobs();
			await payPaybill("QKCHK00001", instructions.reference, 100);
			const first = await sessionLedger(sessionId);
			await payPaybill("QKCHK00001", instructions.reference, 100);

			expect({
				instructions,
				again: again.reference,
				jobs,
				first,
				replay: await sessionLedger(sessionId),
			}).toEqual({
				instructions: {
					account: PAYBILL,
					reference: expect.stringMatching(/^[A-HJ-NP-Z2-9]{8}$/),
					amount: 10_000,
					currency: "KES",
					expires_at: expect.any(String),
					server_time: expect.any(String),
				},
				again: instructions.reference,
				jobs: ["payment:attempt_expire"],
				first: {
					session: "COMPLETE",
					intent: "SUCCEEDED",
					attempt: "SUCCEEDED",
					receipts: 1,
					transactions: 1,
				},
				replay: {
					session: "COMPLETE",
					intent: "SUCCEEDED",
					attempt: "SUCCEEDED",
					receipts: 1,
					transactions: 1,
				},
			});
			const window =
				Date.parse(instructions.expires_at) -
				Date.parse(instructions.server_time);
			expect(window > 890_000 && window <= 900_000).toBe(true);
		});

		test("a Daraja Pull sweep that lists the paybill transfer settles the Checkout session once", async () => {
			const { sessionId, token } = await seedCheckoutSession(pullContext);
			const instructions = await payCheckoutByPaybill(pullContext, token);
			const nowMs = Date.now();
			const lastChunkEnd = formatDarajaPullWindowDate(nowMs);
			pullRows = (request) =>
				request.end_date === lastChunkEnd && (request.offset ?? 0) === 0
					? {
							ResponseRefID: "pull-rows",
							ResponseCode: "1000",
							ResponseMessage: "Success",
							Response: [
								[
									{
										transactionId: "QKPULL0001",
										trxDate: new Date(nowMs - 60_000)
											.toISOString()
											.replace(/\.\d{3}Z$/, "Z"),
										msisdn: PAYER_PHONE,
										sender: "Wanjiru",
										transactiontype: "c2b-pay-bill-debit",
										billreference: instructions.reference.toLowerCase(),
										amount: "100.00",
										organizationname: "Senly Test Ltd",
									},
								],
							],
						}
					: emptyPullResponse();
			const adapter = pullRegistry.adapter("DARAJA", null);
			const network = adapter.describe().networks[0]!;
			const endpointContext = partialFake<GenericEndpointContext>({
				context: pullContext,
			});
			const sweep = () =>
				sweepWindowStreamPull({
					context: pullContext,
					provider: adapter.id,
					stream: adapter.observe!.streams()[0]!,
					account: network.accounts[0]!,
					asset: network.assets[0]!,
					currency: networkCurrency(network)!,
					now: new Date(nowMs),
					calls: pullRegistry.callsFor(adapter),
					recover: (tx) => recoverPulledC2BTransaction(endpointContext, tx),
				});

			const firstSweep = await sweep();
			const first = await sessionLedger(sessionId);
			const secondSweep = await sweep();

			expect({
				firstSweep: firstSweep.status,
				first,
				secondSweep: secondSweep.status,
				after: await sessionLedger(sessionId),
			}).toEqual({
				firstSweep: "advanced",
				first: {
					session: "COMPLETE",
					intent: "SUCCEEDED",
					attempt: "SUCCEEDED",
					receipts: 1,
					transactions: 1,
				},
				secondSweep: "advanced",
				after: {
					session: "COMPLETE",
					intent: "SUCCEEDED",
					attempt: "SUCCEEDED",
					receipts: 1,
					transactions: 1,
				},
			});
		});

		const seedPayLinkInvoice = async (
			options: {
				partialPayments?: "disallowed";
				balanceBeforeFinalize?: number;
			} = {},
		) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `pay-ref-link-${seq}@example.com`,
				first_name: "Wanjiru",
			});
			const draft = await kit.internalAdapter.createInvoice({
				currency: Currency.KES,
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				partial_payments: options.partialPayments,
			});
			await kit.internalAdapter.createInvoiceItem({
				invoice_id: draft.id,
				description: "Consulting",
				quantity: 1,
				unit_amount: 10_000,
				currency: Currency.KES,
			});
			if (options.balanceBeforeFinalize) {
				await grantBalance(customer.id, options.balanceBeforeFinalize);
			}
			const invoice = (await kit.internalAdapter.finalizeInvoice(draft.id))!;
			const { rows } = await kit.pool.query<{ payment_token: string }>(
				"select payment_token from invoices where id = $1",
				[stripPrefix(invoice.id)],
			);
			return { invoice, token: rows[0]!.payment_token };
		};

		const payLinkByPaybill = async (token: string) => {
			seq += 1;
			const paid = await callEndpoint(
				// SAFETY: better-call endpoints accept a direct { body, params, context, request } object in tests.
				initiatePaymentByToken(rateLimiters) as DirectEndpoint,
				{
					params: { token },
					body: { payment_method: { type: "mobile_money", network: "mpesa" } },
					context,
				},
				`pay-link-${seq}`,
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);
			const view = z
				.object({ payment_attempt: buyerAttemptViewSchema })
				.parse(paid.json).payment_attempt;
			if (view.type !== "mobile_money" || view.pay_with_reference === null) {
				throw new Error("expected paybill instructions");
			}
			return view.pay_with_reference;
		};

		test("a pay link without a phone returns paybill instructions and a C2B payment pays the invoice once", async () => {
			const { invoice, token } = await seedPayLinkInvoice();
			const instructions = await payLinkByPaybill(token);
			const jobs = await queuedJobs();
			await payPaybill("QKLINK0001", instructions.reference, 100);
			const first = await kit.internalAdapter.findInvoiceById(invoice.id);
			await payPaybill("QKLINK0001", instructions.reference, 100);
			const counts = await kit.pool.query<{
				receipts: number;
				transactions: number;
			}>(
				`select (select count(*)::int from payment_receipts) as receipts,
				        (select count(*)::int from transactions) as transactions`,
			);

			expect({
				instructions,
				jobs,
				first: first?.status,
				after: (await kit.internalAdapter.findInvoiceById(invoice.id))?.status,
				counts: counts.rows[0],
			}).toEqual({
				instructions: {
					account: PAYBILL,
					reference: expect.stringMatching(/^[A-HJ-NP-Z2-9]{8}$/),
					amount: 10_000,
					currency: "KES",
					expires_at: expect.any(String),
					server_time: expect.any(String),
				},
				jobs: ["payment:attempt_expire"],
				first: "PAID",
				after: "PAID",
				counts: { receipts: 1, transactions: 1 },
			});
		});

		const sessionIntent = async (sessionId: string) =>
			(await kit.internalAdapter.findCheckoutSessionById(sessionId))!
				.payment_intent_id!;

		const intentStatus = async (intentId: string) =>
			(await kit.internalAdapter.findPaymentIntentById(intentId))!.status;

		const returnedPayments = async () => {
			const { rows } = await kit.pool.query<{ returned: number }>(
				`select (select count(*)::int from refunds)
				      + (select count(*)::int from customer_balance_transactions
				           where amount > 0) as returned`,
			);
			return rows[0]!.returned;
		};

		const benefitGrants = async () => {
			const { rows } = await kit.pool.query<{ grants: number }>(
				"select count(*)::int as grants from benefit_grants",
			);
			return rows[0]!.grants;
		};

		test("Checkout gives a new reference after the old one expires, and a payment to the old reference inside watch_until is returned once", async () => {
			const { sessionId, token } = await seedCheckoutSession(context);
			const first = await payCheckoutByPaybill(context, token);
			const firstIntent = await sessionIntent(sessionId);
			await moveWindow(firstIntent, {
				expiresAgoMs: 60_000,
				watchUntilFromNowMs: 600_000,
			});
			const second = await payCheckoutByPaybill(context, token);
			const secondIntent = await sessionIntent(sessionId);

			await payPaybill("QKOLDREF01", first.reference, 100);
			const afterOld = {
				session: (await sessionLedger(sessionId)).session,
				oldIntent: await intentStatus(firstIntent),
				returned: await returnedPayments(),
			};
			await payPaybill("QKOLDREF01", first.reference, 100);
			const replayReturned = await returnedPayments();
			await payPaybill("QKNEWREF01", second.reference, 100);

			expect({
				newReference: second.reference !== first.reference,
				newIntent: secondIntent !== firstIntent,
				afterOld,
				replayReturned,
				final: (await sessionLedger(sessionId)).session,
				newIntentStatus: await intentStatus(secondIntent),
			}).toEqual({
				newReference: true,
				newIntent: true,
				afterOld: { session: "OPEN", oldIntent: "SUCCEEDED", returned: 1 },
				replayReturned: 1,
				final: "COMPLETE",
				newIntentStatus: "SUCCEEDED",
			});
		});

		test("Checkout sends a phone prompt after an unpaid paybill reference", async () => {
			const { sessionId, token } = await seedCheckoutSession(context);
			await payCheckoutByPaybill(context, token);
			const referenceIntent = await sessionIntent(sessionId);
			seq += 1;
			const prompted = await callEndpoint(
				// SAFETY: better-call endpoints accept a direct { body, params, context, request } object in tests.
				payCheckoutSessionByPublicToken(rateLimiters) as DirectEndpoint,
				{
					params: { token },
					body: {
						payment_method: {
							type: "mobile_money",
							network: "mpesa",
							phone: "0712345678",
						},
					},
					context,
				},
				`checkout-prompt-${seq}`,
			);

			expect({
				status: prompted.status,
				newIntent: (await sessionIntent(sessionId)) !== referenceIntent,
				jobs: (await queuedJobs()).sort(),
			}).toEqual({
				status: 202,
				newIntent: true,
				jobs: ["payment:attempt_expire", "payment:attempt_send"],
			});
		});

		test("a pay link returns the live paybill instructions to a second request and a new reference once they expire", async () => {
			const { invoice, token } = await seedPayLinkInvoice();
			const first = await payLinkByPaybill(token);
			const again = await payLinkByPaybill(token);
			const firstIntent = (await kit.internalAdapter.findInvoiceById(
				invoice.id,
			))!.payment_intent_id!;
			await moveWindow(firstIntent, {
				expiresAgoMs: 60_000,
				watchUntilFromNowMs: 600_000,
			});
			const renewed = await payLinkByPaybill(token);
			await payPaybill("QKLINKNEW1", renewed.reference, 100);

			expect({
				again: again.reference,
				renewed: renewed.reference !== first.reference,
				oldIntent: await intentStatus(firstIntent),
				invoice: (await kit.internalAdapter.findInvoiceById(invoice.id))
					?.status,
			}).toEqual({
				again: first.reference,
				renewed: true,
				oldIntent: "CANCELED",
				invoice: "PAID",
			});
		});

		test("a Pull recovery of a settled paybill payment completes a Checkout session whose completion was lost after the payment committed", async () => {
			const { sessionId, token } = await seedCheckoutSession(context);
			const instructions = await payCheckoutByPaybill(context, token);
			const skipped = vi
				.spyOn(settlePaidCheckout, "settleCheckoutForCheckoutIntent")
				.mockResolvedValueOnce(undefined);
			await payPaybill("QKREPAIR01", instructions.reference, 100);
			const afterSkipped = (await sessionLedger(sessionId)).session;
			skipped.mockRestore();
			await recoverPulledC2BTransaction(
				partialFake<GenericEndpointContext>({ context }),
				{
					transaction_id: "QKREPAIR01",
					trx_date: new Date().toISOString(),
					transaction_at: Date.now(),
					msisdn: PAYER_PHONE,
					transaction_type: "c2b-pay-bill-debit",
					bill_ref_number: instructions.reference,
					amount: 10_000,
				},
			);
			const { rows } = await kit.pool.query<{ completed: number }>(
				"select count(*)::int as completed from events where type = 'checkout_session.completed'",
			);

			expect({
				afterSkipped,
				ledger: await sessionLedger(sessionId),
				completedEvents: rows[0]!.completed,
			}).toEqual({
				afterSkipped: "OPEN",
				ledger: {
					session: "COMPLETE",
					intent: "SUCCEEDED",
					attempt: "SUCCEEDED",
					receipts: 1,
					transactions: 1,
				},
				completedEvents: 1,
			});
		});

		test("a paybill payment to an expired Checkout session inside watch_until is returned once and grants nothing", async () => {
			const { sessionId, token } = await seedCheckoutSession(context);
			const instructions = await payCheckoutByPaybill(context, token);
			await kit.internalAdapter.expireCheckoutSession(stripPrefix(sessionId));
			await payPaybill("QKLATECS01", instructions.reference, 100);
			const first = {
				session: (await sessionLedger(sessionId)).session,
				returned: await returnedPayments(),
				grants: await benefitGrants(),
			};
			await payPaybill("QKLATECS01", instructions.reference, 100);

			expect({
				first,
				replay: {
					session: (await sessionLedger(sessionId)).session,
					returned: await returnedPayments(),
					grants: await benefitGrants(),
				},
			}).toEqual({
				first: { session: "EXPIRED", returned: 1, grants: 0 },
				replay: { session: "EXPIRED", returned: 1, grants: 0 },
			});
		});

		test("a payment to a superseded pay-link reference is credited once and the new reference pays the invoice once", async () => {
			const { invoice, token } = await seedPayLinkInvoice();
			const first = await payLinkByPaybill(token);
			const firstIntent = (await kit.internalAdapter.findInvoiceById(
				invoice.id,
			))!.payment_intent_id!;
			await moveWindow(firstIntent, {
				expiresAgoMs: 60_000,
				watchUntilFromNowMs: 600_000,
			});
			const renewed = await payLinkByPaybill(token);

			const books = async () => {
				const current = (await kit.internalAdapter.findInvoiceById(
					invoice.id,
				))!;
				const { rows } = await kit.pool.query<{
					credits: number;
					balance: number;
					receipts: number;
					paid_events: number;
				}>(
					`select
					   (select count(*)::int from customer_balance_transactions
					      where amount > 0) as credits,
					   (select coalesce(sum(balance), 0)::int from customer_balances
					      where customer_id = $1) as balance,
					   (select count(*)::int from payment_receipts) as receipts,
					   (select count(*)::int from events where type = 'invoice.paid') as paid_events`,
					[stripPrefix(invoice.customer_id)],
				);
				return {
					status: current.status,
					amountPaid: current.amount_paid,
					amountDue: current.amount_due,
					...rows[0]!,
				};
			};

			await payPaybill("QKSUPER001", first.reference, 100);
			const afterOld = await books();
			await payPaybill("QKSUPER001", first.reference, 100);
			const afterReplay = await books();
			await payPaybill("QKSUPER002", renewed.reference, 100);

			expect({ afterOld, afterReplay, final: await books() }).toEqual({
				afterOld: {
					status: "OPEN",
					amountPaid: 0,
					amountDue: 10_000,
					credits: 1,
					balance: 10_000,
					receipts: 1,
					paid_events: 0,
				},
				afterReplay: {
					status: "OPEN",
					amountPaid: 0,
					amountDue: 10_000,
					credits: 1,
					balance: 10_000,
					receipts: 1,
					paid_events: 0,
				},
				final: {
					status: "PAID",
					amountPaid: 10_000,
					amountDue: 0,
					credits: 1,
					balance: 10_000,
					receipts: 2,
					paid_events: 1,
				},
			});
		});

		test("C2B validation accepts only a live paybill reference with its exact amount", async () => {
			const validate = async (billRef: string, shillings = 100) =>
				(
					await processC2BValidation(context, {
						TransactionType: "Pay Bill",
						TransID: `QKVAL${billRef}${shillings}`,
						TransTime: "20261128120000",
						TransAmount: String(shillings),
						BusinessShortCode: PAYBILL,
						BillRefNumber: billRef,
						InvoiceNumber: "",
						OrgAccountBalance: "",
						ThirdPartyTransID: "",
						MSISDN: PAYER_PHONE,
						FirstName: "Wanjiru",
						MiddleName: "",
						LastName: "",
					})
				).validation_response.ResultCode;
			const referenceFor = async () => {
				const confirmed = await confirm((await seedIntent()).id, {});
				if (confirmed.next_action?.type !== "pay_with_reference") {
					throw new Error("expected pay_with_reference");
				}
				return confirmed.next_action.reference;
			};
			const live = await referenceFor();
			const paid = await referenceFor();
			await payPaybill("QKVALPAID1", paid, 100);
			const { invoice, token } = await seedPayLinkInvoice();
			const superseded = await payLinkByPaybill(token);
			const supersededIntent = (await kit.internalAdapter.findInvoiceById(
				invoice.id,
			))!.payment_intent_id!;
			await moveWindow(supersededIntent, {
				expiresAgoMs: 60_000,
				watchUntilFromNowMs: 600_000,
			});
			await payLinkByPaybill(token);

			expect({
				live: await validate(live.toLowerCase()),
				wrongAmount: await validate(live, 90),
				unknown: await validate("ZZZZ9999"),
				paid: await validate(paid),
				superseded: await validate(superseded.reference),
			}).toEqual({
				live: "0",
				wrongAmount: "C2B00013",
				unknown: "C2B00012",
				paid: expect.not.stringMatching(/^0$/),
				superseded: "C2B00014",
			});
		});

		test("an unpaid renewed pay-link reference that expires applies the old reference's credit to the invoice once and never reports it failed", async () => {
			const { invoice, token } = await seedPayLinkInvoice();
			const first = await payLinkByPaybill(token);
			const firstIntent = (await kit.internalAdapter.findInvoiceById(
				invoice.id,
			))!.payment_intent_id!;
			await moveWindow(firstIntent, {
				expiresAgoMs: 60_000,
				watchUntilFromNowMs: 600_000,
			});
			await payLinkByPaybill(token);
			const renewedIntent = (await kit.internalAdapter.findInvoiceById(
				invoice.id,
			))!.payment_intent_id!;
			await payPaybill("QKAPPLY001", first.reference, 100);
			const expired = await expireAttempt(renewedIntent);
			const { rows } = await kit.pool.query<{
				credits: number;
				balance: number;
			}>(
				`select
				   (select count(*)::int from customer_balance_transactions
				      where amount > 0) as credits,
				   (select coalesce(sum(balance), 0)::int from customer_balances
				      where customer_id = $1) as balance`,
				[stripPrefix(invoice.customer_id)],
			);

			expect({
				expired: expired.status,
				invoice: await invoiceOutcome(invoice.id),
				...rows[0]!,
				violations: await checkLedgerConservation(kit.adapter),
			}).toEqual({
				expired: "expired",
				invoice: {
					status: "PAID",
					amountPaid: 10_000,
					amountDue: 0,
					balanceApplied: 10_000,
					paid: 1,
					paymentFailed: 0,
				},
				credits: 1,
				balance: 0,
				violations: [],
			});
		});

		test("an expired subscription invoice payment that the balance covers pays the invoice and never puts the subscription past due", async () => {
			const { invoiceId, subscriptionId, intentId, customerId } =
				await seedSubscriptionInvoice();
			await grantBalance(customerId, 10_000);
			const expired = await expireAttempt(intentId);
			const { rows } = await kit.pool.query<{
				status: string;
				subscription_events: number;
			}>(
				`select status,
				   (select count(*)::int from events
				      where object_id = $1 and type like '%subscription%') as subscription_events
				 from subscriptions where id::text = $1`,
				[subscriptionId],
			);

			expect({
				expired: expired.status,
				invoice: await invoiceOutcome(invoiceId),
				subscription: rows[0],
				violations: await checkLedgerConservation(kit.adapter),
			}).toEqual({
				expired: "expired",
				invoice: {
					status: "PAID",
					amountPaid: 10_000,
					amountDue: 0,
					balanceApplied: 10_000,
					paid: 1,
					paymentFailed: 0,
				},
				subscription: { status: "ACTIVE", subscription_events: 0 },
				violations: [],
			});
		});

		test("an expiry with no balance writes invoice.payment_failed once, a repeated expire job included", async () => {
			const { invoice, token } = await seedPayLinkInvoice();
			await payLinkByPaybill(token);
			const intentId = (await kit.internalAdapter.findInvoiceById(invoice.id))!
				.payment_intent_id!;
			const first = await expireAttempt(intentId);
			const repeated = await expireAttempt(intentId);

			expect({
				first: first.status,
				repeated: repeated.status,
				invoice: await invoiceOutcome(invoice.id),
				violations: await checkLedgerConservation(kit.adapter),
			}).toEqual({
				first: "expired",
				repeated: "expired",
				invoice: {
					status: "OPEN",
					amountPaid: 0,
					amountDue: 10_000,
					balanceApplied: 0,
					paid: 0,
					paymentFailed: 1,
				},
				violations: [],
			});
		});

		test("an expiry applies a balance smaller than the amount due as finalization does, even on an invoice that takes only full payments", async () => {
			const { invoice, token } = await seedPayLinkInvoice({
				partialPayments: "disallowed",
				balanceBeforeFinalize: 3_000,
			});
			const afterFinalize = await invoiceOutcome(invoice.id);
			await payLinkByPaybill(token);
			const intentId = (await kit.internalAdapter.findInvoiceById(invoice.id))!
				.payment_intent_id!;
			await grantBalance(invoice.customer_id, 2_000);
			await expireAttempt(intentId);

			expect({
				afterFinalize,
				afterExpiry: await invoiceOutcome(invoice.id),
				violations: await checkLedgerConservation(kit.adapter),
			}).toEqual({
				afterFinalize: {
					status: "OPEN",
					amountPaid: 3_000,
					amountDue: 7_000,
					balanceApplied: 3_000,
					paid: 0,
					paymentFailed: 0,
				},
				afterExpiry: {
					status: "OPEN",
					amountPaid: 5_000,
					amountDue: 5_000,
					balanceApplied: 5_000,
					paid: 0,
					paymentFailed: 1,
				},
				violations: [],
			});
		});

		test.each([
			{
				balance: 10_000,
				settled: { status: "PAID", amountDue: 0, paid: 1, paymentFailed: 0 },
			},
			{
				balance: 0,
				settled: {
					status: "OPEN",
					amountDue: 10_000,
					paid: 0,
					paymentFailed: 1,
				},
			},
		])(
			"an expire job retried after a crash between failing the attempt and settling the invoice decides the outcome once (balance $balance)",
			async ({ balance, settled }) => {
				const { invoice, token } = await seedPayLinkInvoice();
				await payLinkByPaybill(token);
				const intentId = (await kit.internalAdapter.findInvoiceById(
					invoice.id,
				))!.payment_intent_id!;
				if (balance > 0) await grantBalance(invoice.customer_id, balance);
				await crashAfterFailingAttempt(intentId);
				const afterCrash = await invoiceOutcome(invoice.id);
				const retried = await expireAttempt(intentId);
				const repeated = await expireAttempt(intentId);
				const after = await invoiceOutcome(invoice.id);

				expect({
					afterCrash,
					retried: retried.status,
					repeated: repeated.status,
					after: {
						status: after.status,
						amountDue: after.amountDue,
						paid: after.paid,
						paymentFailed: after.paymentFailed,
					},
					violations: await checkLedgerConservation(kit.adapter),
				}).toEqual({
					afterCrash: {
						status: "OPEN",
						amountPaid: 0,
						amountDue: 10_000,
						balanceApplied: 0,
						paid: 0,
						paymentFailed: 0,
					},
					retried: "expired",
					repeated: "expired",
					after: settled,
					violations: [],
				});
			},
		);

		test("an expiry whose balance apply throws still writes invoice.payment_failed once, clears the pending mark and reports the error", async () => {
			const { invoice, token } = await seedPayLinkInvoice();
			await payLinkByPaybill(token);
			const intentId = (await kit.internalAdapter.findInvoiceById(invoice.id))!
				.payment_intent_id!;
			await grantBalance(invoice.customer_id, 2_000);
			await kit.pool.query(
				"update customer_balances set balance = 9000 where customer_id = $1",
				[stripPrefix(invoice.customer_id)],
			);
			await expect(expireAttempt(intentId)).rejects.toMatchObject({
				errorCode: "CUSTOMER_BALANCE_DRIFT",
			});
			await expect(expireAttempt(intentId)).rejects.toMatchObject({
				errorCode: "CUSTOMER_BALANCE_DRIFT",
			});
			const { rows } = await kit.pool.query<{ pending: string | null }>(
				"select raw->>'pending_invoice_failure' as pending from payment_attempts where payment_intent_id = $1",
				[stripPrefix(intentId)],
			);

			expect({
				invoice: await invoiceOutcome(invoice.id),
				pending: rows[0]!.pending,
			}).toEqual({
				invoice: {
					status: "OPEN",
					amountPaid: 0,
					amountDue: 10_000,
					balanceApplied: 0,
					paid: 0,
					paymentFailed: 1,
				},
				pending: null,
			});
		});

		test("an expire job retried after a crash decides the invoice outcome while a detected receipt holds the reference", async () => {
			const { invoice, token } = await seedPayLinkInvoice();
			const { reference } = await payLinkByPaybill(token);
			const intentId = (await kit.internalAdapter.findInvoiceById(invoice.id))!
				.payment_intent_id!;
			await crashAfterFailingAttempt(intentId);
			await detectPaybill("QKDETECT01", reference, 100);
			const detected = (await receipt("QKDETECT01"))?.status;
			const retried = await expireAttempt(intentId);

			expect({
				detected,
				retried: retried.status,
				invoice: await invoiceOutcome(invoice.id),
			}).toEqual({
				detected: "DETECTED",
				retried: "expired",
				invoice: {
					status: "OPEN",
					amountPaid: 0,
					amountDue: 10_000,
					balanceApplied: 0,
					paid: 0,
					paymentFailed: 1,
				},
			});
		});

		const crashAfterFailingAttempt = async (intentId: string) => {
			const attempt = (await kit.internalAdapter.findPaymentAttempt(
				await attemptIdOf(intentId),
			))!;
			await failAttemptAndIntent(
				expireDeps(),
				attempt,
				paymentErrorForOwner(
					context.paymentRegistry,
					{ provider: attempt.provider },
					"reservation_expired",
					new Date(),
				),
				`attempt-expire:${attempt.id}`,
				{ invoiceFailure: "defer" },
			);
		};

		const expireDeps = () => ({
			context,
			adapter: kit.adapter,
			internalAdapter: context.internalAdapter,
			apiVersion: "2026-11-26" as const,
		});

		const attemptIdOf = async (intentId: string) => {
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from payment_attempts where payment_intent_id = $1",
				[stripPrefix(intentId)],
			);
			return rows[0]!.id;
		};

		const expireAttempt = async (intentId: string) => {
			await moveWindow(intentId, {
				expiresAgoMs: 3_600_000,
				watchUntilFromNowMs: -60_000,
			});
			return handleAttemptExpire(
				{ attempt_id: await attemptIdOf(intentId), network: "mpesa" },
				expireDeps(),
			);
		};

		const grantBalance = (customerId: string, amount: number) =>
			creditBalance(
				kit.internalAdapter,
				kit.adapter,
				{
					customerId: stripPrefix(customerId),
					type: "ADJUSTMENT",
					amount,
					currency: Currency.KES,
					idempotencyKey: `grant-${customerId}-${amount}`,
				},
				{ apiVersion: "2026-11-26" },
			);

		const invoiceOutcome = async (invoiceId: string) => {
			const current = (await kit.internalAdapter.findInvoiceById(invoiceId))!;
			const { rows } = await kit.pool.query<{
				paid: number;
				payment_failed: number;
			}>(
				`select
				   count(*) filter (where type = 'invoice.paid')::int as paid,
				   count(*) filter (where type = 'invoice.payment_failed')::int as payment_failed
				 from events where object_id = $1`,
				[stripPrefix(invoiceId)],
			);
			return {
				status: current.status,
				amountPaid: current.amount_paid,
				amountDue: current.amount_due,
				balanceApplied: current.balance_applied,
				paid: rows[0]!.paid,
				paymentFailed: rows[0]!.payment_failed,
			};
		};

		const seedSubscriptionInvoice = async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `pay-ref-sub-${seq}@example.com`,
				first_name: "Wanjiru",
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 10_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: PAYER_PHONE },
				provider: "DARAJA",
			});
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				payment_method_id: stripPrefix(method.id),
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				cancel_at_period_end: false,
			});
			const subscriptionId = stripPrefix(subscription.id);
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from invoices where subscription_id = $1",
				[subscriptionId],
			);
			const invoiceId = rows[0]!.id;
			await kit.pool.query(
				"update invoices set payment_intent_id = null where id = $1",
				[invoiceId],
			);
			await kit.pool.query(
				"delete from payment_intents where invoice_id = $1",
				[invoiceId],
			);
			await kit.pool.query(
				"update subscriptions set status = 'ACTIVE' where id = $1",
				[subscriptionId],
			);
			await kit.internalAdapter.finalizeInvoice(invoiceId);
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoiceId,
			});
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[invoiceId, stripPrefix(intent.id)],
			);
			const confirmed = await confirm(intent.id, {});
			expect(confirmed.next_action?.type).toBe("pay_with_reference");
			return {
				invoiceId,
				subscriptionId,
				intentId: intent.id,
				customerId: customer.id,
			};
		};

		const moveWindow = (
			intentId: string,
			window: { expiresAgoMs: number; watchUntilFromNowMs: number },
		) =>
			kit.pool.query(
				`update payment_attempts
				    set expires_at = now() - ($2 || ' milliseconds')::interval,
				        watch_until = now() + ($3 || ' milliseconds')::interval
				  where payment_intent_id = $1`,
				[
					stripPrefix(intentId),
					String(window.expiresAgoMs),
					String(window.watchUntilFromNowMs),
				],
			);

		test("a paybill payment after expires_at but before watch_until still settles the intent once", async () => {
			const intent = await seedIntent();
			const confirmed = await confirm(intent.id, {});
			const nextAction = confirmed.next_action;
			if (nextAction?.type !== "pay_with_reference") {
				throw new Error("expected pay_with_reference");
			}
			await moveWindow(intent.id, {
				expiresAgoMs: 60_000,
				watchUntilFromNowMs: 600_000,
			});

			await payPaybill("QKLATE0001", nextAction.reference, 100);

			expect(await ledger(intent.id)).toEqual({
				intent: "SUCCEEDED",
				attempt: "SUCCEEDED",
				receipts: 1,
				transactions: 1,
			});
		});

		test("a paybill payment after watch_until never pays the expired intent and stays an unmatched receipt", async () => {
			const intent = await seedIntent();
			const confirmed = await confirm(intent.id, {});
			const nextAction = confirmed.next_action;
			if (nextAction?.type !== "pay_with_reference") {
				throw new Error("expected pay_with_reference");
			}
			await moveWindow(intent.id, {
				expiresAgoMs: 3_600_000,
				watchUntilFromNowMs: -60_000,
			});
			const attemptId = confirmed.latest_attempt!.id;
			const expired = await handleAttemptExpire(
				{ attempt_id: attemptId, network: "mpesa" },
				{
					context,
					adapter: kit.adapter,
					internalAdapter: context.internalAdapter,
					apiVersion: "2026-11-26",
				},
			);

			await payPaybill("QKLATE0002", nextAction.reference, 100);

			expect({
				expired: expired.status,
				ledger: await ledger(intent.id),
				receipt: await receipt("QKLATE0002"),
			}).toEqual({
				expired: "expired",
				ledger: {
					intent: "REQUIRES_CONFIRMATION",
					attempt: "FAILED",
					receipts: 1,
					transactions: 0,
				},
				receipt: {
					status: "UNMATCHED",
					review_reason: null,
					review_events: 0,
				},
			});
		});
	},
);
