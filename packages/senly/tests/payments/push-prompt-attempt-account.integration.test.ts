import { randomUUID } from "node:crypto";

import {
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
} from "@senly/shared";
import type { Job } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { confirmPaymentIntent } from "@/core/api/routes/payment-intents/index";
import { stripPrefix } from "@/core/db/utils";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import type { DarajaAdapter } from "@/core/providers/daraja";
import { loadBullmq } from "@/core/queue/bullmq";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleInvoiceAutoCharge } from "@/core/queue/workers/invoices";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import { resolveDunningConfig } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	InvoiceJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createTestDarajaAdapter,
	TEST_DARAJA_SETTINGS,
} from "@/test-support/daraja";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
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
const PAYBILL = "600123";

const passthrough = createPaymentMiddleware(async () => ({}));
// SAFETY: confirmPaymentIntent only reads the four rate-limiter middleware slots.
const rateLimiters: RateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as never;

const paybillAdapter = (receipt: string): DarajaAdapter => {
	const daraja = createTestDarajaAdapter(undefined, {
		...TEST_DARAJA_SETTINGS,
		collect: { ...TEST_DARAJA_SETTINGS.collect, businessShortCode: PAYBILL },
	});
	if (!daraja.collect)
		throw new Error("the Daraja test adapter has no collect port");
	return {
		...daraja,
		collect: {
			...daraja.collect,
			query: async () => ({
				status: "succeeded",
				receipt,
				amount: BigInt(AMOUNT),
				payer: PHONE.slice(1),
				raw: {},
			}),
		},
	};
};

describe.skipIf(skip !== null)(
	"M-PESA prompt attempts store the paybill short code and pass it to the status-query receipt (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let seq = 0;

		beforeAll(async () => {
			await loadBullmq();
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `attempt-account-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
		}, 120_000);

		afterAll(async () => {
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

		const contextFor = (receipt: string): PaymentContext =>
			// SAFETY: the confirm route and the workers under test read only these context fields.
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
				}),
				secret: "attempt-account-secret-0123456789abcdef",
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				paymentRegistry: new ProviderRegistry().register(
					paybillAdapter(receipt),
				),
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				requestId: "req_attempt_account",
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
					logWarning: () => {},
				},
			}) as never;

		const seedCustomer = async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `attempt-account-${Date.now()}-${seq}@example.com`,
				first_name: "Amina",
				phone_number: PHONE,
			});
			await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: PHONE },
				provider: "DARAJA",
			});
			return customer;
		};

		const seedAutoChargeInvoice = async () => {
			const customer = await seedCustomer();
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
				   set status = 'ACTIVE', collection_method = 'CHARGE_AUTOMATICALLY', days_until_due = null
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
				   set status = 'OPEN', collection_method = 'CHARGE_AUTOMATICALLY',
				       subtotal = $2, total = $2, amount_due = $2,
				       finalized_at = now(), updated_at = now(),
				       number = 'INV-AA-' || right(replace(id::text, '-', ''), 12)
				 where id = $1`,
				[invoiceId, AMOUNT],
			);
			return invoiceId;
		};

		const settleThroughStatusQuery = async (
			context: PaymentContext,
			intentId: string,
			receipt: string,
		) => {
			const [attempt] =
				await kit.internalAdapter.listPaymentAttemptsForIntent(intentId);
			expect(attempt?.account).toBe(PAYBILL);
			await kit.internalAdapter.updatePaymentAttemptStatusIfCurrent(
				attempt!.id,
				[attempt!.status],
				{
					status: "PENDING",
					provider_reference: `ws_CO_${stripPrefix(attempt!.id)}`,
					sent_at: new Date(),
				},
			);
			await handleAttemptCheck(
				{ attempt_id: attempt!.id, network: "mpesa" },
				{
					context,
					adapter: kit.adapter,
					internalAdapter: kit.internalAdapter,
					queues,
					apiVersion: DEFAULT_VERSION,
				},
			);
			const intent = await kit.internalAdapter.findPaymentIntentById(intentId);
			expect(intent?.status).toBe(PaymentIntentStatus.SUCCEEDED);
			const stored =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"mpesa",
					receipt,
				);
			expect(stored?.account).toBe(PAYBILL);
		};

		test("an API confirm stores the paybill on the attempt and the status-query receipt", async () => {
			const receipt = "RCPT_API_CONFIRM";
			const context = contextFor(receipt);
			const customer = await seedCustomer();
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: AMOUNT,
				currency: Currency.KES,
				phone_number: PHONE,
				customer_id: customer.id,
				provider: "DARAJA",
			});

			const input: DirectEndpointInput = {
				method: "POST",
				params: { id: intent.id },
				body: {},
				query: {},
				headers: { "idempotency-key": randomUUID() },
			};
			// SAFETY: confirmPaymentIntent returns a callable better-call endpoint.
			await (confirmPaymentIntent(rateLimiters) as DirectEndpoint)({
				context,
				...input,
			});

			await settleThroughStatusQuery(context, intent.id, receipt);
		});

		test("an auto-charge stores the paybill on the attempt and the status-query receipt", async () => {
			const receipt = "RCPT_AUTO_CHARGE";
			const context = contextFor(receipt);
			const invoiceId = await seedAutoChargeInvoice();

			await handleInvoiceAutoCharge(
				context,
				// SAFETY: the auto-charge handler reads only job.id and job.data.
				{
					id: `ac-${invoiceId}`,
					data: { type: "auto_charge", data: { invoice_id: invoiceId } },
				} as Job<InvoiceJobData>,
				kit.internalAdapter,
				queues,
				kit.adapter,
			);

			const [intent] =
				await kit.internalAdapter.findPaymentIntentsByInvoice(invoiceId);
			expect(intent).toBeDefined();
			await settleThroughStatusQuery(context, intent!.id, receipt);
		});
	},
);
