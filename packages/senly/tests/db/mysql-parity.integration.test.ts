import { ApiError, EndpointError } from "@senly/errors";
import { generateSQL, generateTriggers } from "@senly/schema/engine";
import {
	CheckoutSessionMode,
	CollectionMethod,
	Currency,
	Discount,
	DiscountDuration,
	EventsEnum,
	InvoiceStatus,
	Model,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
	TestClockStatus,
	UsageAggregation,
} from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { RateLimitResult } from "@/core/api/middlewares/rate-limit";
import { createRefund, processRefund } from "@/core/api/routes/refunds/index";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runWithTransaction } from "@/core/context/transaction";
import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type { DatabaseRuntime, MySqlPool } from "@/core/db/runtime";
import { createMySqlRuntime, createPostgresRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { toPaymentReceiptResponse } from "@/core/payments/credit-payment-receipt";
import { announceLinkedPaymentReceipt } from "@/core/payments/linked-payment-receipt";
import {
	refundSendJobId,
	webhookDeliveryJobData,
} from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import { buildRevenueReport } from "@/core/reports/build";
import {
	discountCreateRequestSchema,
	invoiceItemCreateSchema,
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
	usageEventCreateSchema,
	webhookEndpointCreateRequestSchema,
} from "@/core/schemas";
import { resolveDunningConfig } from "@/core/subscriptions/retry-policy";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type {
	InternalQueues,
	PaymentCallbackJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
import { withEndpointSecret } from "@/test-support/endpoint-secret";
import { INVOICE_PAID_DATA } from "@/test-support/event-data";
import { KES_MPESA } from "@/test-support/ledger-network";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const describeLive =
	(pgUnavailableReason() ??
	mysqlUnavailableReason() ??
	redisUnavailableReason())
		? describe.skip
		: describe;

type DialectName = "pg" | "mysql";

interface Backend {
	adapter: DBAdapter<SenlyOptions>;
	internal: InternalAdapter;
	context: PaymentContext;
}

const DIALECTS: DialectName[] = ["pg", "mysql"];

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

const silent = {
	debug: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};

// STRUCTURAL: promise rejection reasons from Promise.allSettled have type unknown and are classified here.
const failureCode = (reason: unknown): string => {
	const cause = reason instanceof EndpointError ? reason.cause : reason;
	if (cause instanceof ApiError) return cause.errorCode;
	if (isUniqueConstraintViolation(cause)) return "DUPLICATE";
	return String(cause);
};

const bind = (runtime: DatabaseRuntime, queues: InternalQueues): Backend => {
	const options = partialFake<SenlyOptions>({
		version: DEFAULT_VERSION,
		redis: { get: async () => null, set: async () => {} },
	});
	// SAFETY: drizzleAdapter builds a DBAdapter for this DatabaseRuntime and SenlyOptions.
	const adapter = drizzleAdapter(runtime)(options) as DBAdapter<SenlyOptions>;
	const internal = createInternalAdapter(adapter, {
		instanceSecret: "mysql-parity-instance-secret-0123456789abcdef",
	});
	const context = partialFake<PaymentContext>({
		options,
		version: DEFAULT_VERSION,
		appName: "parity",
		dunning: resolveDunningConfig(undefined),
		baseURL: "https://merchant.example.com",
		tunnelURL: "",
		adapter,
		internalAdapter: internal,
		internalQueues: queues,
		runtimeEvents: { emit: <T>(value: T) => value },
		plugins: [],
		pluginEvents: {},
		logger: silent,
		paymentRegistry: createTestPaymentRegistry(),
	});
	return { adapter, internal, context };
};

describeLive("billing flows behave the same on MySQL and PostgreSQL", () => {
	let pg: TestDatabase;
	let mysql: MySQLHarness;
	let redis: TestRedis;
	const queues: InternalQueues[] = [];
	// SAFETY: beforeAll populates both "pg" and "mysql" backends before any test runs.
	const backends = {} as Record<DialectName, Backend>;

	beforeAll(async () => {
		stubDarajaCollectEnv();
		vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
		vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
		[pg, mysql, redis] = await Promise.all([
			createTestDatabase(),
			createMySQLHarness(),
			createTestRedis(),
		]);
		await mysql.apply(
			generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
		);
		await mysql.apply(
			generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
		);
		const queuesFor = (dialect: DialectName) => {
			const created = createQueues({
				connection: redis.connection,
				prefix: `parity-${dialect}-${process.pid}`,
			});
			queues.push(created);
			return created;
		};
		backends.pg = bind(
			await createPostgresRuntime(pg.pool, { portableSchema: senlySchema }),
			queuesFor("pg"),
		);
		backends.mysql = bind(
			await createMySqlRuntime(partialFake<MySqlPool>(mysql.pool), {
				portableSchema: senlySchema,
			}),
			queuesFor("mysql"),
		);
	}, 240_000);

	afterAll(async () => {
		vi.unstubAllEnvs();
		await Promise.allSettled(
			queues.flatMap((set) => Object.values(set).map((queue) => queue.close())),
		);
		await Promise.allSettled([
			pg?.teardown(),
			mysql?.teardown(),
			redis?.teardown(),
		]);
	}, 60_000);

	let seq = 0;
	const seedCustomer = (internal: InternalAdapter) => {
		seq += 1;
		return internal.createCustomer({
			email: `parity-${seq}@example.com`,
			first_name: "Ada",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
	};

	const seedRecurringPrice = async (
		internal: InternalAdapter,
		amount: number,
	) => {
		seq += 1;
		const product = await internal.createProduct(
			productCreateRequestSchema.parse({
				name: `Parity plan ${seq}`,
				type: Product.SERVICE,
			}),
		);
		return internal.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				unit_amount: amount,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);
	};

	const seedOneTimePrice = async (
		internal: InternalAdapter,
		amount: number,
	) => {
		seq += 1;
		const product = await internal.createProduct(
			productCreateRequestSchema.parse({
				name: `Parity course ${seq}`,
				type: Product.SERVICE,
			}),
		);
		return internal.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				unit_amount: amount,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			}),
		);
	};

	const seedDraftInvoice = async (
		internal: InternalAdapter,
		lines: number[],
	) => {
		const customer = await seedCustomer(internal);
		const invoice = await internal.createInvoice({
			currency: "KES",
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
		});
		const items = [];
		for (const [index, amount] of lines.entries()) {
			items.push(
				await internal.createInvoiceItem(
					invoiceItemCreateSchema.parse({
						invoice_id: invoice.id,
						description: `Line ${index}`,
						unit_amount: amount,
						quantity: 1,
						currency: Currency.KES,
					}),
				),
			);
		}
		return { customer, invoice, items };
	};

	const success = (
		intentId: string,
		amount: number,
	): PaymentCallbackJobData => ({
		provider: "DARAJA",
		provider_account_id: "600000",
		payment_intent_id: intentId,
		provider_transaction_id: `ws_CO_${intentId}`,
		provider_event_id: `EVT_${intentId}`,
		provider_event_payload_hash: `hash_${intentId}`,
		result_code: 0,
		result_description: "The service request is processed successfully.",
		amount,
	});

	it.each(DIALECTS)(
		"%s: a compare-and-set update that matches no row returns null",
		async (dialect) => {
			const { adapter, internal } = backends[dialect];
			const customer = await seedCustomer(internal);
			const invoice = await internal.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			const id = stripPrefix(invoice.id);
			const transition = () =>
				adapter.update({
					model: "invoices",
					where: [
						{ field: "id", value: id },
						{ field: "status", value: InvoiceStatus.DRAFT },
					],
					update: { status: InvoiceStatus.OPEN },
				});

			expect(await transition()).toMatchObject({ status: InvoiceStatus.OPEN });
			expect(await transition()).toBeNull();
		},
	);

	it.each(DIALECTS)(
		"%s: 50 racing compare-and-set transitions let exactly one win",
		async (dialect) => {
			const { adapter, internal } = backends[dialect];
			const customer = await seedCustomer(internal);
			const invoice = await internal.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			const id = stripPrefix(invoice.id);
			const results = await Promise.all(
				Array.from({ length: 50 }, () =>
					adapter.update({
						model: "invoices",
						where: [
							{ field: "id", value: id },
							{ field: "status", value: InvoiceStatus.DRAFT },
						],
						update: { status: InvoiceStatus.VOID },
					}),
				),
			);
			expect(results.filter(Boolean)).toHaveLength(1);
		},
	);

	it.each(DIALECTS)(
		"%s: two racing advances move a test clock READY → ADVANCING once",
		async (dialect) => {
			const { internal } = backends[dialect];
			const clock = await internal.createTestClock({
				name: "race",
				frozen_time: new Date("2030-01-01Z"),
			});
			const results = await Promise.all(
				[0, 1].map(() =>
					internal.transitionTestClock(
						clock.id,
						[TestClockStatus.READY, TestClockStatus.FAILED],
						{
							status: TestClockStatus.ADVANCING,
							advance_target: new Date("2030-02-01Z"),
						},
					),
				),
			);
			expect(results.filter(Boolean)).toHaveLength(1);
		},
	);

	it.each(DIALECTS)(
		"%s: each queued test clock outcome goes to exactly one caller",
		async (dialect) => {
			const { internal } = backends[dialect];
			const clock = await internal.createTestClock({
				name: "queue",
				frozen_time: new Date("2030-01-01Z"),
			});
			await internal.pushTestClockOutcomes(clock.id, [
				{ kind: "payment", network: "mpesa", outcome: "insufficient_funds" },
				{ kind: "payment", network: "mpesa", outcome: "success" },
			]);
			const taken = await Promise.all(
				[0, 1, 2].map(() =>
					internal.takeTestClockOutcome(clock.id, "payment", "mpesa"),
				),
			);
			expect(taken.filter(Boolean).sort()).toEqual([
				"insufficient_funds",
				"success",
			]);
			expect(taken.filter((outcome) => outcome === null)).toHaveLength(1);
		},
	);

	it.each(DIALECTS)(
		"%s: an event reaches every webhook endpoint subscribed to its type",
		async (dialect) => {
			const { internal } = backends[dialect];
			seq += 1;
			const endpoint = await internal.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: `https://hooks.example.com/${dialect}/${seq}`,
						enabled_events: [EventsEnum.INVOICE_PAID],
						api_version: DEFAULT_VERSION,
					}),
				),
			);
			const event = await internal.createEvent({
				type: EventsEnum.INVOICE_PAID,
				data: INVOICE_PAID_DATA,
				object_type: "invoice",
				object_id: `in_${seq}`,
				api_version: DEFAULT_VERSION,
			});
			const subscribed = await internal.findWebhookEndpointsForEvent(
				EventsEnum.INVOICE_PAID,
			);
			expect(subscribed.map((row) => row.id)).toContain(endpoint.id);
			expect(
				await internal.findWebhookEndpointsForEvent(EventsEnum.INVOICE_VOIDED),
			).not.toContainEqual(expect.objectContaining({ id: endpoint.id }));
			expect(event.id).toMatch(/^evt_/);
		},
	);

	it.each(DIALECTS)(
		"%s: a checkout payment does not link when the session's promotion code changed after it was read",
		async (dialect) => {
			const { internal } = backends[dialect];
			const customer = await seedCustomer(internal);
			const price = await seedOneTimePrice(internal, 1_000);
			const session = await internal.createCheckoutSession({
				currency: "KES",
				mode: CheckoutSessionMode.PAYMENT,
				customer_id: stripPrefix(customer.id),
				customer_email: customer.email,
				success_url: "/billing/success",
				cancel_url: "/billing/cancel",
				line_items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
				metadata: {},
			});
			seq += 1;
			const discount = await internal.createDiscount(
				discountCreateRequestSchema.parse({
					code: `PARITY${dialect.toUpperCase()}${seq}`,
					type: Discount.PERCENTAGE,
					percent_off: 50,
					currency: Currency.KES,
					minimum_amount: 0,
					maximum_discount_amount: 0,
					max_uses_per_customer: 10,
				}),
			);
			const intent = await internal.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: stripPrefix(customer.id),
				provider: "DARAJA",
			});
			await internal.updateCheckoutSession(stripPrefix(session.id), {
				discount_id: discount.id,
			});

			const stale = await internal.linkCheckoutSessionPaymentIntent(
				stripPrefix(session.id),
				null,
				[],
				intent.id,
				{ payment_intent_id: intent.id, net_amount: 0, tax_amount: 0 },
			);
			const current = await internal.linkCheckoutSessionPaymentIntent(
				stripPrefix(session.id),
				null,
				[discount.id],
				intent.id,
				{ payment_intent_id: intent.id, net_amount: 0, tax_amount: 0 },
			);

			expect(stale).toBeNull();
			expect(current?.payment_intent_id).toBe(intent.id);
		},
	);

	it.each(DIALECTS)(
		"%s: payment_receipt.linked goes out once, only for a receipt sent as unmatched, and is queued when the transaction commits",
		async (dialect) => {
			const { adapter, internal, context } = backends[dialect];
			const customer = await seedCustomer(internal);
			seq += 1;
			await internal.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: `https://hooks.example.com/linked/${dialect}/${seq}`,
						enabled_events: [EventsEnum.PAYMENT_RECEIPT_LINKED],
						api_version: DEFAULT_VERSION,
					}),
				),
			);
			const receiptFor = (transactionId: string) =>
				internal.createPaymentReceipt({
					currency: "KES",
					provider: "DARAJA",
					provider_transaction_id: transactionId,
					payment_reference: "NO-SUCH-REF",
					amount: 7_500,
					provider_transaction_time: "20261105120000",
					occurred_at: Math.floor(Date.now() / 1000),
					account: "600000",
					payer_phone_number: "254700000001",
					payer_is_masked: false,
					raw: {},
					network: "mpesa",
					asset_id: "KES",
					asset_amount: "7500",
				});
			const announced = await receiptFor(`QKLA${dialect}${seq}`);
			const silentReceipt = await receiptFor(`QKLS${dialect}${seq}`);
			const announcedId = addPrefix("payment_receipts", announced.id);
			await internal.createEvent({
				type: EventsEnum.PAYMENT_RECEIPT_UNMATCHED,
				data: {
					payment_receipt: toPaymentReceiptResponse(announced, {
						fundsBalance: false,
						customerId: null,
					}),
				},
				object_type: "payment_receipt",
				object_id: announcedId,
				api_version: DEFAULT_VERSION,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.PAYMENT_RECEIPT_UNMATCHED,
					announcedId,
				),
			});
			const intentFor = () =>
				internal.createPaymentIntent({
					amount: 7_500,
					currency: Currency.KES,
					phone_number: "+254700000001",
					customer_id: stripPrefix(customer.id),
					provider: "DARAJA",
				});
			const [firstIntent, secondIntent] = [
				await intentFor(),
				await intentFor(),
			];
			const writer = { apiVersion: DEFAULT_VERSION };
			const queuedJob = async (eventId: string) => {
				const [delivery] = await internal.findWebhookDeliveriesByEvent(
					stripPrefix(eventId),
				);
				return context.internalQueues!.webhook.getJob(
					`wh-${webhookDeliveryJobData(delivery!).delivery_id}`,
				);
			};

			let queuedBeforeCommit:
				| Awaited<ReturnType<typeof queuedJob>>
				| "not checked" = "not checked";
			const { linked, silent } = await runWithTransaction(
				adapter,
				async () => {
					const linkedEvent = await announceLinkedPaymentReceipt(
						context,
						(await internal.claimPaymentReceipt(
							announced.id,
							stripPrefix(firstIntent.id),
						))!,
						writer,
					);
					queuedBeforeCommit = await queuedJob(linkedEvent!.id);
					const silentEvent = await announceLinkedPaymentReceipt(
						context,
						(await internal.claimPaymentReceipt(
							silentReceipt.id,
							stripPrefix(secondIntent.id),
						))!,
						writer,
					);
					return { linked: linkedEvent, silent: silentEvent };
				},
				{ requireTransaction: true },
			);
			const again = await announceLinkedPaymentReceipt(
				context,
				(await internal.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"mpesa",
					announced.provider_transaction_id,
				))!,
				writer,
			);

			expect(linked?.type).toBe(EventsEnum.PAYMENT_RECEIPT_LINKED);
			expect(silent).toBeNull();
			expect(again?.id).toBe(linked?.id);
			expect(queuedBeforeCommit).toBeUndefined();
			expect(await queuedJob(linked!.id)).toBeTruthy();
		},
	);

	it.each(DIALECTS)(
		"%s: deleteMany reports the number of rows it removed",
		async (dialect) => {
			const { adapter, internal } = backends[dialect];
			const { invoice } = await seedDraftInvoice(internal, [100, 200, 300]);
			const removed = await adapter.deleteMany({
				model: "invoice_line_items",
				where: [{ field: "invoice_id", value: stripPrefix(invoice.id) }],
			});
			expect(removed).toBe(3);
		},
	);

	it.each(DIALECTS)(
		"%s: 20 concurrent line edits leave the invoice total equal to its lines",
		async (dialect) => {
			const { internal } = backends[dialect];
			const { invoice, items } = await seedDraftInvoice(
				internal,
				Array.from({ length: 20 }, (_, index) => 100 + index),
			);
			await Promise.all(
				items.map((item, index) =>
					internal.updateInvoiceItem(item.id, { quantity: 2 + (index % 3) }),
				),
			);
			const reloaded = await internal.findInvoiceById(invoice.id);
			const lineSum = items.reduce(
				(sum, item, index) => sum + item.unit_amount * (2 + (index % 3)),
				0,
			);
			expect(reloaded).toMatchObject({ subtotal: lineSum, total: lineSum });
		},
	);

	const settleFlow = async (dialect: DialectName) => {
		const { adapter, internal, context } = backends[dialect];
		const price = await seedOneTimePrice(internal, 30_000);
		const customer = await seedCustomer(internal);
		const invoice = await internal.createInvoice({
			currency: "KES",
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
		});
		await internal.createInvoiceItem(
			invoiceItemCreateSchema.parse({
				invoice_id: invoice.id,
				description: "Course",
				unit_amount: 30_000,
				quantity: 2,
				price_id: price.id,
				currency: Currency.KES,
			}),
		);
		const finalized = await internal.finalizeInvoice(invoice.id);
		const intent = await internal.createPaymentIntent({
			amount: finalized?.amount_due ?? 0,
			currency: Currency.KES,
			phone_number: customer.phone_number ?? "+254700000000",
			customer_id: customer.id,
			provider: "DARAJA",
			invoice_id: invoice.id,
		});
		await internal.updateInvoice(invoice.id, { payment_intent_id: intent.id });
		await internal.confirmPaymentIntent(intent.id);
		const callback = success(stripPrefix(intent.id), intent.amount);
		const outcomes = await Promise.allSettled(
			Array.from({ length: 40 }, () =>
				handlePaymentCallbackDurable(
					callback,
					context,
					internal,
					adapter,
					DEFAULT_VERSION,
				),
			),
		);
		const settled = await internal.findInvoiceById(invoice.id);
		const paid = await internal.findPaymentIntentById(intent.id);
		const ledger = await adapter.findMany({
			model: "ledger_entries",
			where: [{ field: "source_id", value: stripPrefix(intent.id) }],
		});
		return {
			rejected: outcomes.flatMap((outcome) =>
				outcome.status === "rejected" ? [failureCode(outcome.reason)] : [],
			),
			invoice: {
				status: settled?.status,
				subtotal: settled?.subtotal,
				total: settled?.total,
				amount_paid: settled?.amount_paid,
				amount_due: settled?.amount_due,
			},
			intent: paid?.status,
			ledger: ledger
				.map((row) => `${row.account}:${row.direction}:${row.amount}`)
				.sort(),
			violations: await checkLedgerConservation(adapter),
		};
	};

	it("an invoice paid by 40 duplicate success callbacks settles the same way on both", async () => {
		const [onPg, onMysql] = await Promise.all([
			settleFlow("pg"),
			settleFlow("mysql"),
		]);
		expect(onPg.invoice).toEqual({
			status: InvoiceStatus.PAID,
			subtotal: 60_000,
			total: 60_000,
			amount_paid: 60_000,
			amount_due: 0,
		});
		expect(onPg.intent).toBe(PaymentIntentStatus.SUCCEEDED);
		expect(onPg.violations).toEqual([]);
		expect(onMysql).toEqual(onPg);
	}, 60_000);

	const DAY_MS = 24 * 60 * 60 * 1000;

	const random = (seed: number) => () => {
		seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
		return seed / 2_147_483_648;
	};

	const subscriptionYearFlow = async (
		dialect: DialectName,
		rates: { tax: number; discountPercent: number } = {
			tax: 16,
			discountPercent: 15,
		},
	) => {
		const { adapter, internal } = backends[dialect];
		seq += 1;
		const product = await internal.createProduct(
			productCreateRequestSchema.parse({
				name: `Parity plan ${seq}`,
				type: Product.SERVICE,
				tax: rates.tax,
			}),
		);
		const flat = await internal.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				unit_amount: 3_333,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);
		const meter = await internal.createMeter(
			meterCreateSchema.parse({
				name: `Calls ${seq}`,
				slug: `calls_${seq}`,
				event_name: `calls.${seq}`,
				aggregation: UsageAggregation.SUM,
				aggregation_property: "quantity",
				active: true,
			}),
		);
		const metered = await internal.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				meter_id: meter.id,
				unit_amount: 7,
				currency: Currency.KES,
				type: Price.METERED,
				pricing_model: Model.PER_UNIT,
				usage_aggregation: UsageAggregation.SUM,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);
		const discount = await internal.createDiscount(
			discountCreateRequestSchema.parse({
				code: `PARITY${seq}`,
				type: Discount.PERCENTAGE,
				percent_off: rates.discountPercent,
				currency: Currency.KES,
				minimum_amount: 0,
				maximum_discount_amount: 0,
				duration: DiscountDuration.REPEATING,
				duration_in_months: 3,
				applies_to_all_products: true,
				applies_to_all_prices: true,
			}),
		);
		seq += 1;
		const customer = await internal.createCustomer({
			email: `parity-${seq}@example.com`,
			first_name: "Ada",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
			external_id: `parity-user-${dialect}-${seq}`,
		});
		const subscription = await internal.createSubscription({
			customer_id: customer.id,
			items: [
				{ price_id: flat.id, quantity: 3 },
				{ price_id: metered.id, quantity: 1 },
			],
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
			discount_id: discount.id,
		});
		const subscriptionId = stripPrefix(subscription.id);
		const meteredItem = subscription.items.find(
			(item) => stripPrefix(item.price.id) === stripPrefix(metered.id),
		);
		if (!meteredItem) throw new Error("metered item missing");
		const initial = new Set(
			(
				await adapter.findMany({
					model: "invoices",
					where: [{ field: "subscription_id", value: subscriptionId }],
				})
			).map((invoice) => invoice.id),
		);

		const subscribedAt = new Date(Date.UTC(2025, 11, 31, 23, 59, 59, 999));
		for (const invoiceId of initial) {
			await adapter.update({
				model: "invoices",
				where: [{ field: "id", value: invoiceId }],
				update: { period_start: subscribedAt },
			});
		}

		const next = random(42);
		let start = new Date(Date.UTC(2026, 0, 31, 23, 59, 59, 999));
		for (let month = 0; month < 12; month++) {
			const end = new Date(start.getTime() + 30 * DAY_MS + 1);
			await adapter.update({
				model: "subscriptions",
				where: [{ field: "id", value: subscriptionId }],
				update: { current_period_start: start, current_period_end: end },
			});
			const startSeconds = Math.ceil(start.getTime() / 1000);
			const endSeconds = Math.floor(end.getTime() / 1000);
			await Promise.all(
				Array.from({ length: 40 }, (_, index) =>
					internal.createUsageEvent({
						...usageEventCreateSchema.parse({
							external_customer_id: customer.external_id,
							event_name: meter.event_name,
							properties: { quantity: 1 + Math.floor(next() * 1_000) },
							idempotency_key: `usage-${dialect}-${seq}-${month}-${index}`,
						}),
						timestamp: new Date(
							(index === 0
								? startSeconds
								: index === 1
									? endSeconds
									: startSeconds +
										Math.floor(next() * (endSeconds - startSeconds))) * 1000,
						),
					}),
				),
			);
			await internal.createRenewalInvoice(subscriptionId, { start, end });
			start = end;
		}

		// SAFETY: adapter.findMany returns snake_case invoice columns at runtime.
		const invoices = (await adapter.findMany({
			model: "invoices",
			where: [{ field: "subscription_id", value: subscriptionId }],
			sortBy: { field: "period_start", direction: "asc" },
		})) as Array<{
			id: string;
			subtotal: number;
			discount: number;
			tax: number;
			total: number;
			amount_due: number;
			period_start: Date | null;
		}>;
		const rows = [];
		for (const invoice of invoices) {
			if (initial.has(invoice.id)) continue;
			// SAFETY: adapter.findMany returns snake_case invoice_line_items columns at runtime.
			const lines = (await adapter.findMany({
				model: "invoice_line_items",
				where: [{ field: "invoice_id", value: invoice.id }],
				sortBy: { field: "amount", direction: "desc" },
			})) as Array<{
				amount: number;
				quantity: number;
				discount_amount: number;
				tax_amount: number;
			}>;
			rows.push({
				period_start: invoice.period_start?.toISOString() ?? null,
				subtotal: invoice.subtotal,
				discount: invoice.discount,
				tax: invoice.tax,
				total: invoice.total,
				amount_due: invoice.amount_due,
				lines: lines.map(
					(line) =>
						`${line.quantity}x=${line.amount}-${line.discount_amount}+${line.tax_amount}`,
				),
			});
		}
		return rows;
	};

	it("a year of monthly renewals with tax, a repeating discount and metered usage bills the same on both", async () => {
		const [onPg, onMysql] = await Promise.all([
			subscriptionYearFlow("pg"),
			subscriptionYearFlow("mysql"),
		]);
		expect(onPg.length).toBe(12);
		expect(onPg.map((invoice) => invoice.discount > 0)).toEqual([
			true,
			true,
			...Array.from({ length: 10 }, () => false),
		]);
		for (const invoice of onPg) {
			expect(invoice.tax).toBeGreaterThan(0);
			expect(invoice.total).toBe(
				invoice.subtotal - invoice.discount + invoice.tax,
			);
			expect(invoice.lines.some((line) => line.startsWith("1x=0"))).toBe(false);
		}
		expect(onMysql).toEqual(onPg);
	}, 120_000);

	it("a year of renewals at a 7.5% tax and a 12.5% discount bills the same on both and stores basis points", async () => {
		const rates = { tax: 7.5, discountPercent: 12.5 };
		const [onPg, onMysql] = await Promise.all([
			subscriptionYearFlow("pg", rates),
			subscriptionYearFlow("mysql", rates),
		]);
		expect(onPg.length).toBe(12);
		expect(onPg[0]?.discount).toBeGreaterThan(0);
		for (const invoice of onPg) {
			expect(invoice.tax).toBeGreaterThan(0);
			expect(invoice.total).toBe(
				invoice.subtotal - invoice.discount + invoice.tax,
			);
		}
		expect(onMysql).toEqual(onPg);
		for (const dialect of DIALECTS) {
			const { adapter } = backends[dialect];
			const products = await adapter.findMany({
				model: "products",
				where: [{ field: "tax_basis_points", value: 750 }],
			});
			const discounts = await adapter.findMany({
				model: "discounts",
				where: [{ field: "percent_basis_points", value: 1_250 }],
			});
			expect(products.length).toBeGreaterThan(0);
			expect(discounts.length).toBeGreaterThan(0);
		}
	}, 120_000);

	it.each(DIALECTS)(
		"%s: 30 racing seat assignments on a 5-seat item fill exactly 5 seats",
		async (dialect) => {
			const { adapter, internal } = backends[dialect];
			const price = await seedRecurringPrice(internal, 1_000);
			const customer = await seedCustomer(internal);
			const subscription = await internal.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 5 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			const itemId = stripPrefix(subscription.items[0]!.id);
			const outcomes = await Promise.allSettled(
				Array.from({ length: 30 }, (_, index) =>
					runWithTransaction(adapter, () =>
						internal.assignSubscriptionSeat({
							subscription_item_id: itemId,
							external_seat_id: `user-${index % 10}`,
						}),
					),
				),
			);
			const codes = outcomes.map((outcome) =>
				outcome.status === "fulfilled"
					? "ASSIGNED"
					: failureCode(outcome.reason),
			);
			expect(codes.filter((code) => code === "ASSIGNED")).toHaveLength(5);
			expect(
				codes.filter(
					(code) =>
						!["ASSIGNED", "SEAT_LIMIT_REACHED", "DUPLICATE"].includes(code),
				),
			).toEqual([]);
			expect(await internal.countAssignedSubscriptionSeats(itemId)).toBe(5);
		},
	);

	const dunningFlow = async (dialect: DialectName) => {
		const { adapter, internal, context } = backends[dialect];
		const price = await seedRecurringPrice(internal, 4_500);
		const customer = await seedCustomer(internal);
		const paymentMethod = await internal.createPaymentMethod({
			customer_id: customer.id,
			payer: { type: "phone", value: customer.phone_number! },
			provider: "DARAJA",
		});
		const subscription = await internal.createSubscription({
			customer_id: stripPrefix(customer.id),
			items: [{ price_id: price.id, quantity: 1 }],
			collection_method: CollectionMethod.SEND_INVOICE,
			payment_method_id: paymentMethod.id,
			cancel_at_period_end: false,
		});
		const subscriptionId = stripPrefix(subscription.id);
		await adapter.update({
			model: "subscriptions",
			where: [{ field: "id", value: subscriptionId }],
			update: { status: SubscriptionStatus.ACTIVE },
		});
		const [draft] = await adapter.findMany({
			model: "invoices",
			where: [{ field: "subscription_id", value: subscriptionId }],
		});
		if (!draft) throw new Error("subscription has no invoice");
		if (draft.status === InvoiceStatus.DRAFT) {
			await internal.finalizeInvoice(draft.id);
		}
		const [intent] = await adapter.findMany({
			model: "payment_intents",
			where: [{ field: "invoice_id", value: draft.id }],
		});
		if (!intent) throw new Error("subscription invoice has no payment intent");
		await internal.updateInvoice(draft.id, { payment_intent_id: intent.id });
		await internal.confirmPaymentIntent(intent.id);
		const failure = {
			...success(stripPrefix(intent.id), intent.amount),
			result_code: 1032,
			result_description: "Request cancelled by user",
		};
		const outcomes = await Promise.allSettled(
			Array.from({ length: 20 }, () =>
				handlePaymentCallbackDurable(
					failure,
					context,
					internal,
					adapter,
					DEFAULT_VERSION,
				),
			),
		);
		const invoice = await internal.findInvoiceById(draft.id);
		const dunning = await internal.findInvoiceDunningState(draft.id);
		return {
			rejected: outcomes.flatMap((outcome) =>
				outcome.status === "rejected" ? [failureCode(outcome.reason)] : [],
			),
			dunningAttempts: dunning?.attempt_count,
			intent: (await internal.findPaymentIntentById(intent.id))?.status,
			subscription: (await internal.findSubscriptionById(subscriptionId))
				?.status,
			invoice: {
				status: invoice?.status,
				attempt_count: invoice?.attempt_count,
				amount_due: invoice?.amount_due,
			},
		};
	};

	it("20 duplicate failure callbacks take one dunning step the same way on both", async () => {
		const [onPg, onMysql] = await Promise.all([
			dunningFlow("pg"),
			dunningFlow("mysql"),
		]);
		expect(onPg).toMatchObject({
			rejected: [],
			intent: PaymentIntentStatus.REQUIRES_CONFIRMATION,
			subscription: SubscriptionStatus.PAST_DUE,
			dunningAttempts: 1,
			invoice: { status: InvoiceStatus.OPEN, attempt_count: 0 },
		});
		expect(onMysql).toEqual(onPg);
	}, 60_000);

	const refundFlow = async (dialect: DialectName) => {
		const { adapter, internal, context } = backends[dialect];
		const customer = await seedCustomer(internal);
		const intent = await internal.createPaymentIntent({
			amount: 50_000,
			currency: Currency.KES,
			phone_number: customer.phone_number ?? "+254700000000",
			customer_id: customer.id,
			provider: "DARAJA",
		});
		await internal.confirmPaymentIntent(intent.id);
		await handlePaymentCallbackDurable(
			success(stripPrefix(intent.id), 50_000),
			context,
			internal,
			adapter,
			DEFAULT_VERSION,
		);
		const create = async (key: string) => {
			try {
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with DirectEndpointInput.
				const endpoint = createRefund(rateLimiters) as DirectEndpoint;
				// SAFETY: passing asResponse: true makes the better-call endpoint resolve to a Response.
				const response = (await endpoint({
					body: { payment_intent_id: intent.id, amount: 10_000 },
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
						headers: { "idempotency-key": key },
					}),
					asResponse: true,
				})) as Response;
				// SAFETY: the refund route returns JSON carrying an optional error.code.
				const body = (await response.json()) as { error?: { code?: string } };
				return `${response.status}:${body.error?.code ?? "created"}`;
			} catch (error) {
				return `thrown:${failureCode(error)}`;
			}
		};
		seq += 1;
		const sameKey = await Promise.all(
			Array.from({ length: 20 }, () => create(`refund-${dialect}-${seq}`)),
		);
		const distinctKeys = await Promise.all(
			Array.from({ length: 20 }, (_, index) =>
				create(`refund-${dialect}-${seq}-${index}`),
			),
		);
		const refunds = await adapter.findMany({
			model: "refunds",
			where: [{ field: "payment_intent_id", value: stripPrefix(intent.id) }],
		});
		return {
			unexpected: [...sameKey, ...distinctKeys].filter(
				(outcome) =>
					!/^(201|409):|^thrown:(REFUND_ALREADY_IN_FLIGHT|IDEMPOTENCY_IN_PROGRESS)$/.test(
						outcome,
					),
			),
			refunds: refunds.map((refund) => `${refund.amount}:${refund.status}`),
		};
	};

	it("40 concurrent refund requests open one refund the same way on both", async () => {
		const [onPg, onMysql] = await Promise.all([
			refundFlow("pg"),
			refundFlow("mysql"),
		]);
		expect(onPg).toEqual({ unexpected: [], refunds: ["10000:PENDING"] });
		expect(onMysql).toEqual(onPg);
	}, 60_000);

	const processFlow = async (dialect: DialectName) => {
		const { adapter, internal, context } = backends[dialect];
		const customer = await seedCustomer(internal);
		const intent = await internal.createPaymentIntent({
			amount: 20_000,
			currency: Currency.KES,
			phone_number: customer.phone_number ?? "+254700000000",
			customer_id: customer.id,
			provider: "DARAJA",
		});
		await internal.confirmPaymentIntent(intent.id);
		await handlePaymentCallbackDurable(
			success(stripPrefix(intent.id), 20_000),
			context,
			internal,
			adapter,
			DEFAULT_VERSION,
		);
		const call = async (
			endpoint: DirectEndpoint,
			input: DirectEndpointInput,
		) => {
			// SAFETY: passing asResponse: true makes the better-call endpoint resolve to a Response.
			const response = (await endpoint({
				...input,
				context,
				asResponse: true,
			})) as Response;
			// SAFETY: refund routes return JSON carrying id and status.
			return (await response.json()) as { id: string; status: string };
		};
		seq += 1;
		// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with DirectEndpointInput.
		const createRefundEndpoint = createRefund(rateLimiters) as DirectEndpoint;
		const pending = await call(createRefundEndpoint, {
			body: { payment_intent_id: intent.id },
			request: new Request("https://merchant.example.com", {
				method: "POST",
				headers: { "idempotency-key": `process-${dialect}-${seq}` },
			}),
		});
		// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with DirectEndpointInput.
		const processRefundEndpoint = processRefund(rateLimiters) as DirectEndpoint;
		const processed = await call(processRefundEndpoint, {
			body: {},
			params: { id: pending.id },
			request: new Request("https://merchant.example.com", {
				method: "POST",
				headers: { "idempotency-key": crypto.randomUUID() },
			}),
		});
		const job = await context.internalQueues?.payment.getJob(
			refundSendJobId(processed.id),
		);
		const stored = await internal.findPaymentIntentById(intent.id);
		return {
			refund: processed.status,
			job: job?.name ?? null,
			intent: stored?.status,
		};
	};

	it("processing a refund of a succeeded payment queues its reversal the same way on both", async () => {
		const [onPg, onMysql] = await Promise.all([
			processFlow("pg"),
			processFlow("mysql"),
		]);
		expect(onPg).toEqual({
			refund: "PROCESSING",
			job: "payment:refund_send",
			intent: PaymentIntentStatus.SUCCEEDED,
		});
		expect(onMysql).toEqual(onPg);
	}, 60_000);

	it("the day revenue report groups ledger entries at Nairobi midnight the same on both when the MySQL server runs in +03:00", async () => {
		const entries = [
			["PROVIDER_CLEARING", "DEBIT", 1_000, "2031-03-01 20:59:59.000000"],
			["PROVIDER_CLEARING", "DEBIT", 2_000, "2031-03-01 21:00:00.000000"],
			["REVENUE", "CREDIT", 400, "2031-03-01 21:00:00.000000"],
			["PROVIDER_CLEARING", "CREDIT", 500, "2031-03-03 20:59:59.999999"],
		] as const;
		for (const [index, [account, direction, amount, at]] of entries.entries()) {
			const provider = account === "PROVIDER_CLEARING" ? "DARAJA" : null;
			const id = `00000000-0000-4000-8000-0000000031${String(index).padStart(2, "0")}`;
			const group = `00000000-0000-4000-8000-0000000032${String(index).padStart(2, "0")}`;
			await pg.pool.query(
				`insert into ledger_entries (id, entry_group_id, account, direction, amount, currency, source_type, source_id, created_at, provider)
				 values ($1, $2, $3, $4, $5, 'KES', 'parity', $6, $7, $8)`,
				[id, group, account, direction, amount, id, `${at}+00`, provider],
			);
			await mysql.pool.query(
				`insert into ledger_entries (id, entry_group_id, account, direction, amount, currency, source_type, source_id, created_at, provider)
				 values (?, ?, ?, ?, ?, 'KES', 'parity', ?, ?, ?)`,
				[id, group, account, direction, amount, id, at, provider],
			);
		}
		const start = Date.parse("2031-02-28T21:00:00Z") / 1000;
		const end = Date.parse("2031-03-05T21:00:00Z") / 1000;
		const connection = await mysql.pool.getConnection();
		try {
			await connection.query("set time_zone = '+03:00'");
			const runtime = await createMySqlRuntime(
				partialFake<MySqlPool>(connection),
				{ portableSchema: senlySchema },
			);
			const options = partialFake<SenlyOptions>({ version: DEFAULT_VERSION });
			// SAFETY: drizzleAdapter builds a DBAdapter for this DatabaseRuntime and SenlyOptions.
			const mysqlAdapter = drizzleAdapter(runtime)(
				options,
			) as DBAdapter<SenlyOptions>;
			const onMysql = await buildRevenueReport(
				mysqlAdapter,
				{ start, end, interval: "day" },
				end,
			);
			const onPg = await buildRevenueReport(
				backends.pg.adapter,
				{ start, end, interval: "day" },
				end,
			);
			expect(onMysql).toEqual(onPg);
			expect(onPg.data.map((day) => day.payments_collected)).toEqual([
				1_000, 2_000, 0, 0, 0,
			]);
			expect(onPg.data.map((day) => day.refunded)).toEqual([0, 0, 500, 0, 0]);
			expect(onPg.data[1]!.net_revenue).toBe(400);
		} finally {
			await connection.query("set time_zone = '+00:00'");
			connection.release();
		}
	}, 60_000);

	it("mysql: rows stamped by a column default read back in UTC when the server runs in +03:00", async () => {
		const connection = await mysql.pool.getConnection();
		try {
			await connection.query("set time_zone = '+03:00'");
			const runtime = await createMySqlRuntime(
				partialFake<MySqlPool>(connection),
				{ portableSchema: senlySchema },
			);
			const options = partialFake<SenlyOptions>({ version: DEFAULT_VERSION });
			// SAFETY: drizzleAdapter builds a DBAdapter for this DatabaseRuntime and SenlyOptions.
			const adapter = drizzleAdapter(runtime)(
				options,
			) as DBAdapter<SenlyOptions>;
			const before = Date.now();
			const entries = await postLedgerGroup(
				adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: 1_000,
					sourceId: uuidv7(),
				}),
			);
			for (const entry of entries) {
				expect(
					Math.abs(new Date(entry.created_at).getTime() - before),
				).toBeLessThan(60_000);
			}
		} finally {
			await connection.query("set time_zone = '+00:00'");
			connection.release();
		}
	});
});
