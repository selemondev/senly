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
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import type { ProviderCircuitBreakers } from "@/core/circuit-breaker";
import { stripPrefix } from "@/core/db/utils";
import {
	enqueueInvoiceAutoCharge,
	enqueueSubscriptionRenewal,
} from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleInvoiceAutoCharge } from "@/core/queue/workers/invoices";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import {
	createWorkers,
	shutdownWorkers,
} from "@/core/queue/workers/worker.config";
import {
	priceCreateSchema,
	productCreateRequestSchema,
	webhookEndpointCreateRequestSchema,
} from "@/core/schemas";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	InvoiceJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { testDarajaProvider, darajaFixtureEnv } from "@/test-support/daraja";
import { withEndpointSecret } from "@/test-support/endpoint-secret";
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

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
let phoneSeq = 0;
const nextPhone = () => {
	phoneSeq += 1;
	return `+2547${String(Date.now() % 10_000).padStart(4, "0")}${String(phoneSeq).padStart(4, "0")}`;
};
const OVER_LIMIT = 25_000_100;
const MAX_ATTEMPTS = 4;

describe.skipIf(skip !== null)(
	"auto-charge above the M-PESA limit (real PostgreSQL + BullMQ)",
	() => {
		setDefaultTimeout(90_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let workers: WorkerInstances;
		let context: PaymentContext;
		let priceId: string;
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
			const prefix = `test-ac-limit-${Math.trunc(process.hrtime()[1]).toString(36)}`;
			queues = createQueues({
				connection: redis.connection,
				prefix,
				email: true,
			});
			context = partialFake<PaymentContext>({
				options: partialFake<PaymentContext["options"]>({
					version: DEFAULT_VERSION,
				}),
				dunning: DEFAULT_DUNNING_CONFIG,
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				paymentRegistry,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: partialFake<PaymentContext["logger"]>({
					info: () => {},
					warn: (message, detail) => {
						warnings.push({ message, detail });
					},
					error: () => {},
				}),
			});
			// SAFETY: no Daraja call is made on these paths, so the client and breakers are never read.
			workers = createWorkers({
				context,
				connection: redis.connection,
				prefix,
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,

				breakers: {} as ProviderCircuitBreakers,
				queues,
				apiVersion: DEFAULT_VERSION,
				webhookSecret: "test_webhook_secret",
			});
			await Promise.all([
				workers.invoice.waitUntilReady(),
				workers.subscription.waitUntilReady(),
			]);
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Fleet plan ${randomUUID()}`,
					type: Product.SERVICE,
				}),
			);
			productId = product.id;
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: OVER_LIMIT,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			priceId = price.id;
			await kit.internalAdapter.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: `https://${randomUUID()}.invalid/hooks`,
						enabled_events: [
							EventsEnum.INVOICE_PAYMENT_FAILED,
							EventsEnum.SUBSCRIPTION_UPDATED,
						],
						api_version: DEFAULT_VERSION,
					}),
				),
			);
		}, 120_000);

		afterAll(async () => {
			uninstall();
			if (workers) await shutdownWorkers(workers);
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		const run = async (
			worker: "invoice" | "subscription",
			job: Job | undefined,
			promote = false,
		): Promise<string> => {
			if (!job) throw new Error("job missing");
			const target = workers[worker];
			const { promise, resolve } = Promise.withResolvers<void>();
			const onSettled = (settled: Job | undefined) => {
				if (settled?.id === job.id) resolve();
			};
			target.on("completed", onSettled);
			target.on("failed", onSettled);
			try {
				if (promote) await job.promote();
				const state = await job.getState();
				if (state === "waiting" || state === "active" || state === "delayed") {
					await promise;
				}
				return await job.getState();
			} finally {
				target.off("completed", onSettled);
				target.off("failed", onSettled);
			}
		};

		const until = async <T>(
			read: () => Promise<T>,
			done: (value: T) => boolean,
			timeoutMs = 30_000,
		): Promise<T> => {
			const deadline = Date.now() + timeoutMs;
			for (;;) {
				const value = await read();
				if (done(value)) return value;
				if (Date.now() > deadline) {
					throw new Error(`condition not met: ${JSON.stringify(value)}`);
				}
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
		};

		const seedCustomer = async () => {
			const phone = nextPhone();
			const customer = await kit.internalAdapter.createCustomer({
				email: `ac-limit-${randomUUID()}@example.com`,
				first_name: "Wanjiru",
				phone_number: phone,
			});
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: phone },
				provider: "daraja",
			});
			return { customer, method };
		};

		const seedActiveSubscription = async (
			status: SubscriptionStatus = SubscriptionStatus.ACTIVE,
		) => {
			const { customer, method } = await seedCustomer();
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
			await kit.pool.query("update prices set unit_amount = $2 where id = $1", [
				stripPrefix(price.id),
				OVER_LIMIT,
			]);
			await kit.pool.query(
				"update subscriptions set status = $2 where id = $1",
				[subscriptionId, status],
			);
			return { customer, subscriptionId, subscription };
		};

		const invoicesOf = async (subscriptionId: string) =>
			(
				await kit.pool.query<{
					id: string;
					status: string;
					amount_due: number;
					attempt_count: number;
					auto_advance: boolean;
					collection_method: string;
				}>(
					`select id, status, amount_due::int, attempt_count, auto_advance, collection_method
					   from invoices where subscription_id = $1 order by created_at, number nulls first`,
					[subscriptionId],
				)
			).rows;

		const seedOpenInvoice = async (
			status: SubscriptionStatus = SubscriptionStatus.ACTIVE,
		) => {
			const seeded = await seedActiveSubscription(status);
			const [invoice] = await invoicesOf(seeded.subscriptionId);
			await kit.pool.query(
				"update invoices set payment_intent_id = null where id = $1",
				[invoice!.id],
			);
			await kit.pool.query(
				"delete from payment_intents where invoice_id = $1",
				[invoice!.id],
			);
			await kit.pool.query(
				"update invoices set subtotal = $2, total = $2, amount_due = $2 where id = $1",
				[invoice!.id, OVER_LIMIT],
			);
			await kit.internalAdapter.finalizeInvoice(invoice!.id);
			return { ...seeded, invoiceId: invoice!.id };
		};

		const eventsOf = async (objectId: string, type: string) =>
			(
				await kit.pool.query<{
					id: string;
					data: { error?: { code: string } };
				}>("select id, data from events where type = $1 and object_id = $2", [
					type,
					stripPrefix(objectId),
				])
			).rows;

		const subscriptionStatus = async (subscriptionId: string) =>
			(
				await kit.pool.query<{ status: string }>(
					"select status from subscriptions where id = $1",
					[stripPrefix(subscriptionId)],
				)
			).rows[0]?.status;

		const paymentIntentsOf = async (invoiceId: string) =>
			(
				await kit.pool.query<{ id: string }>(
					"select id from payment_intents where invoice_id = $1",
					[stripPrefix(invoiceId)],
				)
			).rows;

		const deliveriesOf = async (eventId: string) =>
			(
				await kit.pool.query<{ id: string }>(
					"select id from webhook_deliveries where event_id = $1",
					[stripPrefix(eventId)],
				)
			).rows;

		const autoChargeJob = (invoiceId: string): Job<InvoiceJobData> =>
			// SAFETY: the handler reads only the job id and data.
			({
				id: `limit-direct-${randomUUID()}`,
				data: { type: "auto_charge", data: { invoice_id: invoiceId } },
			}) as Job<InvoiceJobData>;

		const dunningJobs = async (invoiceId: string) =>
			(await queues.subscription.getJobs(["waiting", "delayed"])).filter(
				(job) =>
					job.data.type === "dunning" &&
					stripPrefix(job.data.data.invoice_id) === stripPrefix(invoiceId),
			);

		const chargeOnQueue = async (invoiceId: string) =>
			run(
				"invoice",
				await enqueueInvoiceAutoCharge(
					queues,
					{ invoice_id: invoiceId },
					{ jobId: `limit-${randomUUID()}` },
				),
			);

		test("a renewal above the M-PESA limit waits for payment without recording a failed attempt", async () => {
			const { subscription, subscriptionId } = await seedActiveSubscription();
			const [first] = await invoicesOf(subscriptionId);
			await kit.pool.query(
				"update invoices set status = 'PAID', amount_paid = total, amount_due = 0 where id = $1",
				[first!.id],
			);
			const periodEnd = new Date(
				Math.floor((Date.now() - HOUR_MS) / 1000) * 1000,
			);
			await kit.pool.query(
				`update subscriptions set current_period_start = $2, current_period_end = $3,
				        billing_cycle_anchor = $2 where id = $1`,
				[
					subscriptionId,
					new Date(periodEnd.getTime() - 31 * DAY_MS),
					periodEnd,
				],
			);
			await kit.pool.query(
				"update invoices set period_start = $2, period_end = $3 where id = $1",
				[first!.id, new Date(periodEnd.getTime() - 31 * DAY_MS), periodEnd],
			);

			const renewal = await enqueueSubscriptionRenewal(queues, {
				subscription_id: subscription.id,
				period_end: periodEnd.toISOString(),
			});
			expect(await run("subscription", renewal)).toBe("completed");

			const renewed = await until(
				() => invoicesOf(subscriptionId),
				(rows) => rows.length === 2 && rows[1]!.status === InvoiceStatus.OPEN,
			);
			const open = renewed[1]!;
			expect(open.collection_method).toBe(CollectionMethod.SEND_INVOICE);
			expect(open.amount_due).toBe(OVER_LIMIT);
			expect(open.attempt_count).toBe(0);
			expect(await paymentIntentsOf(open.id)).toEqual([]);
			expect(await eventsOf(open.id, "invoice.payment_failed")).toEqual([]);
			const [reminder] = await until(
				() => dunningJobs(open.id),
				(jobs) => jobs.length === 1,
			);
			expect(reminder?.data).toMatchObject({
				type: "dunning",
				data: { attempt: 1 },
			});
			expect(await subscriptionStatus(subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
		});

		test("a queued over-limit charge fails once and follows the configured unpaid schedule", async () => {
			const { invoiceId, subscriptionId } = await seedOpenInvoice();
			expect(await chargeOnQueue(invoiceId)).toBe("completed");
			const [open] = await invoicesOf(subscriptionId);
			if (!open) throw new Error("Missing open invoice");
			const failures = await until(
				() => eventsOf(open.id, "invoice.payment_failed"),
				(rows) => rows.length >= 1,
			);
			await until(
				() => dunningJobs(open.id),
				(jobs) => jobs.length === 1,
			);

			expect(open.collection_method).toBe(CollectionMethod.SEND_INVOICE);
			expect(open.amount_due).toBe(OVER_LIMIT);
			expect(open.status).toBe(InvoiceStatus.OPEN);
			expect(open.auto_advance).toBe(false);
			expect(open.attempt_count).toBe(MAX_ATTEMPTS);
			expect(await paymentIntentsOf(open.id)).toEqual([]);
			expect(failures.map((row) => row.data.error?.code)).toEqual([
				"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
			]);
			expect(await deliveriesOf(failures[0]!.id)).toHaveLength(1);
			expect(await subscriptionStatus(subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			expect(
				await eventsOf(subscriptionId, "subscription.updated"),
			).toHaveLength(1);
			expect(warnings).toContainEqual({
				message:
					"Auto-charge refused: the payment method cannot charge this amount",
				detail: expect.objectContaining({
					code: "PAYMENT_AMOUNT_EXCEEDS_LIMIT",
					amount_due: OVER_LIMIT,
				}),
			});

			const [dunning] = await dunningJobs(open.id);
			expect(dunning?.data).toMatchObject({
				type: "dunning",
				data: { attempt: MAX_ATTEMPTS + 1, max_attempts: MAX_ATTEMPTS },
			});
			const delay = dunning?.opts.delay ?? 0;
			expect(delay).toBeGreaterThan(7 * DAY_MS - 60_000);
			expect(delay).toBeLessThan(8 * DAY_MS + 2 * HOUR_MS);

			expect(await chargeOnQueue(open.id)).toBe("completed");
			expect(await chargeOnQueue(open.id)).toBe("completed");
			expect(await eventsOf(open.id, "invoice.payment_failed")).toHaveLength(1);
			expect(
				await eventsOf(subscriptionId, "subscription.updated"),
			).toHaveLength(1);
			expect(await dunningJobs(open.id)).toHaveLength(1);

			if (!dunning) throw new Error("Missing end action");
			await dunning.promote();
			await until(
				() => dunning.getState(),
				(state) => state === "delayed",
			);
			expect(await subscriptionStatus(subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			const deadline = (
				await kit.internalAdapter.findInvoiceDunningState(open.id)
			)?.next_payment_attempt;
			if (!deadline) throw new Error("Missing end time");
			vi.useFakeTimers({ toFake: ["Date"], now: deadline });
			try {
				expect(await run("subscription", dunning, true)).toBe("completed");
			} finally {
				vi.useRealTimers();
			}

			const [exhausted] = (await invoicesOf(subscriptionId)).slice(-1);
			expect(exhausted?.status).toBe(InvoiceStatus.UNCOLLECTIBLE);
			expect(await subscriptionStatus(subscriptionId)).toBe(
				SubscriptionStatus.UNPAID,
			);
			expect(await paymentIntentsOf(open.id)).toEqual([]);
			expect(await eventsOf(open.id, "invoice.payment_failed")).toHaveLength(1);
		});

		test("running the auto-charge job twice in sequence records one failure and one PAST_DUE transition", async () => {
			const { invoiceId, subscriptionId } = await seedOpenInvoice();

			expect(await chargeOnQueue(invoiceId)).toBe("completed");
			expect(await chargeOnQueue(invoiceId)).toBe("completed");

			const invoice = await kit.internalAdapter.findInvoiceById(invoiceId);
			expect(await eventsOf(invoiceId, "invoice.payment_failed")).toHaveLength(
				1,
			);
			expect(
				await eventsOf(subscriptionId, "subscription.updated"),
			).toHaveLength(1);
			expect(await subscriptionStatus(subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			expect(invoice?.attempt_count).toBe(0);
			expect(
				(await kit.internalAdapter.findInvoiceDunningState(invoiceId))
					?.attempt_count,
			).toBe(MAX_ATTEMPTS);
			expect(invoice?.auto_advance).toBe(false);
			expect(await paymentIntentsOf(invoiceId)).toEqual([]);
		});

		test("running the auto-charge job concurrently records one failure and one PAST_DUE transition", async () => {
			const { invoiceId, subscriptionId } = await seedOpenInvoice();

			await Promise.all(
				Array.from({ length: 4 }, () =>
					handleInvoiceAutoCharge(
						context,
						autoChargeJob(invoiceId),
						kit.internalAdapter,
						queues,
						kit.adapter,
						undefined,
					),
				),
			);

			const invoice = await kit.internalAdapter.findInvoiceById(invoiceId);
			expect(await eventsOf(invoiceId, "invoice.payment_failed")).toHaveLength(
				1,
			);
			expect(
				await eventsOf(subscriptionId, "subscription.updated"),
			).toHaveLength(1);
			expect(await subscriptionStatus(subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			expect(invoice?.attempt_count).toBe(0);
			expect(
				(await kit.internalAdapter.findInvoiceDunningState(invoiceId))
					?.attempt_count,
			).toBe(MAX_ATTEMPTS);
			expect(await paymentIntentsOf(invoiceId)).toEqual([]);
		});

		test("an over-limit invoice on a subscription that is already PAST_DUE ends reminders without a second subscription.updated", async () => {
			const { invoiceId, subscriptionId } = await seedOpenInvoice(
				SubscriptionStatus.PAST_DUE,
			);

			expect(await chargeOnQueue(invoiceId)).toBe("completed");

			const invoice = await kit.internalAdapter.findInvoiceById(invoiceId);
			expect(invoice?.attempt_count).toBe(0);
			expect(
				(await kit.internalAdapter.findInvoiceDunningState(invoiceId))
					?.attempt_count,
			).toBe(MAX_ATTEMPTS);
			expect(invoice?.auto_advance).toBe(false);
			expect(await eventsOf(invoiceId, "invoice.payment_failed")).toHaveLength(
				1,
			);
			expect(await eventsOf(subscriptionId, "subscription.updated")).toEqual(
				[],
			);
			expect(await subscriptionStatus(subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			expect(await paymentIntentsOf(invoiceId)).toEqual([]);
		});

		test("an over-limit invoice on a send-invoice subscription records a failed payment, stops automatic collection and creates no payment", async () => {
			const { customer, method } = await seedCustomer();
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				payment_method_id: stripPrefix(method.id),
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			const [invoice] = await invoicesOf(stripPrefix(subscription.id));
			await kit.internalAdapter.finalizeInvoice(invoice!.id);

			expect(await chargeOnQueue(invoice!.id)).toBe("completed");

			const refused = await kit.internalAdapter.findInvoiceById(invoice!.id);
			const failures = await eventsOf(invoice!.id, "invoice.payment_failed");
			expect(await paymentIntentsOf(invoice!.id)).toEqual([]);
			expect(failures.map((row) => row.data.error?.code)).toEqual([
				"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
			]);
			expect(refused?.status).toBe("OPEN");
			expect(refused?.auto_advance).toBe(false);
			expect(await eventsOf(subscription.id, "subscription.updated")).toEqual(
				[],
			);
		});
	},
);
