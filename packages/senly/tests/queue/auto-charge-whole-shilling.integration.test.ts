import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import type { LogFieldInput } from "@senly/logger";
import {
	CollectionMethod,
	Currency,
	EventsEnum,
	InvoiceStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { isUnrecoverableError } from "@/core/queue/bullmq";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handleInvoiceAutoCharge,
	settleExhaustedInvoiceAutoCharge,
} from "@/core/queue/workers/invoices";
import { createRuntimeEvents } from "@/core/runtime/events";
import {
	priceCreateSchema,
	productCreateRequestSchema,
	webhookEndpointCreateRequestSchema,
} from "@/core/schemas";
import {
	classifyRetryCode,
	DEFAULT_DUNNING_CONFIG,
} from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	InvoiceJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { testDarajaProvider, darajaFixtureEnv } from "@/test-support/daraja";
import { withEndpointSecret } from "@/test-support/endpoint-secret";
import { createInactivePaymentRegistry } from "@/test-support/inactive-payment-registry";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import { installCatalog } from "@/test-support/provider-scope";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

type AutoChargePayload = Extract<
	InvoiceJobData,
	{ type: "auto_charge" }
>["data"];

const skip = integrationUnavailableReason();
const VAT_TOTAL = 3_477;
const MAX_ATTEMPTS = 4;
let phoneSeq = 0;

describe.skipIf(skip !== null)(
	"auto-charge of an invoice that is not whole shillings (real PostgreSQL + BullMQ)",
	() => {
		setDefaultTimeout(90_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;
		let productId: string;
		const warnings: Array<{
			message: string;
			detail: LogFieldInput | undefined;
		}> = [];

		let uninstall: () => void;
		beforeAll(async () => {
			uninstall = installCatalog({
				providers: { daraja: testDarajaProvider(darajaFixtureEnv()) },
				transfers: [],
				mode: "test",
			});
			const paymentRegistry = createTestPaymentRegistry();
			kit = await createTestDatabase(DEFAULT_VERSION, () => paymentRegistry);
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-ac-whole-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentContext>({
				options: { version: DEFAULT_VERSION },
				dunning: DEFAULT_DUNNING_CONFIG,
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				paymentRegistry,
				runtimeEvents: createRuntimeEvents(),
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: (message: string, detail?: LogFieldInput) => {
						warnings.push({ message, detail });
					},
					error: () => {},
					set: () => {},
					logWarning: () => {},
					flush: async () => {},
				},
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Seat plan ${randomUUID()}`,
					type: Product.SERVICE,
				}),
			);
			productId = product.id;
			await kit.internalAdapter.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: `https://${randomUUID()}.invalid/hooks`,
						enabled_events: [EventsEnum.INVOICE_PAYMENT_FAILED],
						api_version: DEFAULT_VERSION,
					}),
				),
			);
		}, 120_000);

		afterAll(async () => {
			uninstall();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		const seedOpenInvoice = async (amountDue: number) => {
			phoneSeq += 1;
			const phone = `+2547${String(Date.now() % 10_000).padStart(4, "0")}${String(phoneSeq).padStart(4, "0")}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `ac-whole-${randomUUID()}@example.com`,
				first_name: "Wanjiru",
				phone_number: phone,
			});
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: phone },
				provider: "daraja",
			});
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: productId,
					unit_amount: 10_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				payment_method_id: stripPrefix(method.id),
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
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
				"update subscriptions set status = $2 where id = $1",
				[subscriptionId, SubscriptionStatus.ACTIVE],
			);
			await kit.internalAdapter.finalizeInvoice(invoiceId);
			await kit.pool.query(
				"update invoices set subtotal = $2, total = $2, amount_due = $2 where id = $1",
				[invoiceId, amountDue],
			);
			return { invoiceId, subscriptionId };
		};

		const autoCharge = (invoiceId: string, dunningAttempt?: number) => {
			const payload: AutoChargePayload = { invoice_id: invoiceId };
			if (dunningAttempt !== undefined) {
				payload.dunning_attempt = dunningAttempt;
			}
			return handleInvoiceAutoCharge(
				context,
				partialFake<Job<InvoiceJobData>>({
					id: `whole-${randomUUID()}`,
					data: {
						type: "auto_charge",
						data: payload,
					},
				}),
				kit.internalAdapter,
				queues,
				kit.adapter,
				undefined,
			);
		};

		const failures = async (invoiceId: string) =>
			(
				await kit.pool.query<{ data: { error?: { code: string } } }>(
					"select data from events where type = 'invoice.payment_failed' and object_id = $1",
					[stripPrefix(invoiceId)],
				)
			).rows;

		const intents = async (invoiceId: string) =>
			(
				await kit.pool.query<{ id: string }>(
					"select id from payment_intents where invoice_id = $1",
					[stripPrefix(invoiceId)],
				)
			).rows;

		const ledgerRows = async () =>
			(
				await kit.pool.query<{ n: number }>(
					"select count(*)::int as n from ledger_entries",
				)
			).rows[0]!.n;

		test("a renewal invoice of 3477 records one invalid_amount failure, creates no payment intent or ledger entry and queues no prompt", async () => {
			const { invoiceId, subscriptionId } = await seedOpenInvoice(VAT_TOTAL);
			const ledgerBefore = await ledgerRows();

			await autoCharge(invoiceId);
			await autoCharge(invoiceId);
			await autoCharge(invoiceId, 2);

			const invoice = await kit.internalAdapter.findInvoiceById(invoiceId);
			expect(
				(await failures(invoiceId)).map((row) => row.data.error?.code),
			).toEqual(["invalid_amount"]);
			expect(classifyRetryCode("invalid_amount")).toBe("stop");
			expect(await intents(invoiceId)).toEqual([]);
			expect(await ledgerRows()).toBe(ledgerBefore);
			expect(invoice).toMatchObject({
				status: InvoiceStatus.OPEN,
				auto_advance: false,
				attempt_count: 0,
				next_payment_attempt: null,
				amount_due: VAT_TOTAL,
			});
			expect(
				(
					await kit.pool.query<{ status: string }>(
						"select status from subscriptions where id = $1",
						[subscriptionId],
					)
				).rows[0]?.status,
			).toBe(SubscriptionStatus.PAST_DUE);
			const prompts = (
				await queues.subscription.getJobs(["waiting", "delayed"])
			).filter(
				(job) =>
					job.data.type === "dunning" &&
					stripPrefix(job.data.data.invoice_id) === invoiceId &&
					job.data.data.attempt <= MAX_ATTEMPTS,
			);
			expect(prompts).toEqual([]);
			expect(warnings).toContainEqual({
				message:
					"Auto-charge refused: invoice amount is not on the currency step",
				detail: expect.objectContaining({
					code: "invalid_amount",
					amount_due: VAT_TOTAL,
				}),
			});
		});

		test("an auto-charge while M-PESA is inactive fails unrecoverably on the first run, creates no payment intent and records payment_method_inactive", async () => {
			const { invoiceId } = await seedOpenInvoice(10_000);
			const inactive: PaymentContext = {
				...context,
				paymentRegistry: createInactivePaymentRegistry(),
			};
			const job = partialFake<Job<InvoiceJobData>>({
				id: `inactive-${randomUUID()}`,
				data: { type: "auto_charge", data: { invoice_id: invoiceId } },
			});

			let thrown: Error | null = null;
			try {
				await handleInvoiceAutoCharge(
					inactive,
					job,
					kit.internalAdapter,
					queues,
					kit.adapter,
					undefined,
				);
			} catch (error) {
				if (!(error instanceof Error)) throw error;
				thrown = error;
			}
			await settleExhaustedInvoiceAutoCharge(
				inactive,
				kit.internalAdapter,
				kit.adapter,
				job,
				thrown,
			);

			expect(isUnrecoverableError(thrown)).toBe(true);
			expect(thrown).toMatchObject({ errorCode: "PAYMENT_METHOD_INACTIVE" });
			expect(await intents(invoiceId)).toEqual([]);
			expect(
				(await failures(invoiceId)).map((row) => row.data.error?.code),
			).toEqual(["payment_method_inactive"]);
		});
	},
);
