import { daraja } from "@senly/provider/daraja";
import {
	CollectionMethod,
	Currency,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { resumeSubscription } from "@/core/api/routes/subscriptions/index";
import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handleInvoiceAutoCharge,
	handleInvoiceDunningSweep,
	handleInvoiceFinalize,
} from "@/core/queue/workers/invoices";
import { recoverInvoiceCharge } from "@/core/queue/workers/recover-invoice-charges";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import {
	recordHeldCollection,
	requeueHeldCollection,
} from "@/core/subscriptions/resume";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	InvoiceJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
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
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

describe.skipIf(skip !== null)(
	"collection of a paused subscription's invoices (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;
		let restoreCatalog: () => void;

		beforeAll(async () => {
			restoreCatalog = installCatalog({
				providers: { daraja: daraja() },
				mode: "test",
				transfers: [],
			});
			const paymentRegistry = createTestPaymentRegistry();
			kit = await createTestDatabase(DEFAULT_VERSION, () => paymentRegistry);
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				email: true,
				prefix: `test-paused-${Math.trunc(process.hrtime()[1]).toString(36)}`,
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
				paymentRegistry,
				internalQueues: queues,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			restoreCatalog?.();
			context?.paymentRegistry.shutdown();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await queues.invoice.obliterate({ force: true });
		});

		let seq = 0;
		const seedSubscription = async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `paused-${Date.now()}-${seq}@example.com`,
				first_name: "Otieno",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Paused plan ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 40_000,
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
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from invoices where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);
			const invoiceId = rows[0]?.id;
			if (!invoiceId) throw new Error("the subscription has no invoice");
			return { subscription, invoiceId };
		};

		const setStatus = (subscriptionId: string, status: SubscriptionStatus) =>
			kit.pool.query(
				"update subscriptions set status = $2, paused_at = $3 where id = $1",
				[
					stripPrefix(subscriptionId),
					status,
					status === SubscriptionStatus.PAUSED ? new Date() : null,
				],
			);

		const invoiceRow = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				attempt_count: number;
			}>("select status, attempt_count from invoices where id = $1", [
				invoiceId,
			]);
			return rows[0];
		};

		const invoiceJob = (data: InvoiceJobData) =>
			partialFake<Job<InvoiceJobData>>({ id: "paused-collection-test", data });

		const callResumeSubscription = (
			subscriptionId: string,
			internalQueues = queues,
		) => {
			// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
			const endpoint = resumeSubscription(rateLimiters) as DirectEndpoint;
			return endpoint({
				method: "POST",
				params: { id: subscriptionId },
				body: {},
				context: { ...context, internalQueues },
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": crypto.randomUUID() },
				}),
				asResponse: true,
			});
		};

		test("finalize leaves a paused subscription's draft alone", async () => {
			const { subscription, invoiceId } = await seedSubscription();
			await setStatus(subscription.id, SubscriptionStatus.PAUSED);

			await handleInvoiceFinalize(
				context,
				invoiceJob({ type: "finalize", data: { invoice_id: invoiceId } }),
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

			expect((await invoiceRow(invoiceId))?.status).toBe("DRAFT");
		});

		test("the auto-finalize scan skips a paused subscription's due draft", async () => {
			const paused = await seedSubscription();
			const active = await seedSubscription();
			await setStatus(paused.subscription.id, SubscriptionStatus.PAUSED);
			await kit.pool.query(
				"update invoices set period_start = $1, period_end = $2 where id = any($3)",
				[
					new Date(Date.now() - 31 * DAY_MS),
					new Date(Date.now() - DAY_MS),
					[paused.invoiceId, active.invoiceId],
				],
			);

			const due = await kit.internalAdapter.findInvoicesDueForAutoFinalize(
				new Date(),
			);

			const ids = due.map((invoice) => stripPrefix(invoice.id));
			expect(ids).toContain(active.invoiceId);
			expect(ids).not.toContain(paused.invoiceId);
		});

		test("auto-charge starts no payment for a paused subscription's open invoice", async () => {
			const { subscription, invoiceId } = await seedSubscription();
			await kit.internalAdapter.finalizeInvoice(invoiceId);
			await setStatus(subscription.id, SubscriptionStatus.PAUSED);

			await handleInvoiceAutoCharge(
				context,
				invoiceJob({ type: "auto_charge", data: { invoice_id: invoiceId } }),
				kit.internalAdapter,
				queues,
				kit.adapter,
			);

			const { rows } = await kit.pool.query(
				"select 1 from payment_intents where invoice_id = $1",
				[invoiceId],
			);
			expect(rows).toEqual([]);
		});

		test("the dunning sweep passes over a paused subscription's overdue invoice", async () => {
			const paused = await seedSubscription();
			const active = await seedSubscription();
			for (const { invoiceId } of [paused, active]) {
				await kit.internalAdapter.finalizeInvoice(invoiceId);
			}
			await kit.pool.query(
				"update invoices set due_date = $1 where id = any($2)",
				[
					new Date(Date.now() - 30 * DAY_MS),
					[paused.invoiceId, active.invoiceId],
				],
			);
			await setStatus(paused.subscription.id, SubscriptionStatus.PAUSED);

			await handleInvoiceDunningSweep(
				context,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

			expect(await invoiceRow(paused.invoiceId)).toEqual({
				status: "OPEN",
				attempt_count: 0,
			});
			expect((await invoiceRow(active.invoiceId))?.status).toBe(
				"UNCOLLECTIBLE",
			);
		});

		test("resuming re-drives collection of the invoices held while paused", async () => {
			const { subscription, invoiceId } = await seedSubscription();
			await kit.pool.query(
				"update subscriptions set collection_method = 'SEND_INVOICE', days_until_due = null where id = $1",
				[stripPrefix(subscription.id)],
			);
			await kit.pool.query(
				"update invoices set collection_method = 'SEND_INVOICE', due_date = null where id = $1",
				[invoiceId],
			);
			await kit.internalAdapter.finalizeInvoice(invoiceId);
			await setStatus(subscription.id, SubscriptionStatus.PAUSED);
			await queues.invoice.add(
				"invoice:auto_charge",
				{ type: "auto_charge", data: { invoice_id: invoiceId } },
				{ jobId: `inv-ac-${invoiceId}` },
			);

			await callResumeSubscription(subscription.id);

			const charges = (
				await queues.invoice.getJobs(["waiting", "delayed", "prioritized"])
			).filter(
				(job) =>
					job.data.type === "auto_charge" &&
					stripPrefix(job.data.data.invoice_id) === invoiceId,
			);
			expect(charges.some((job) => job.id !== `inv-ac-${invoiceId}`)).toBe(
				true,
			);
		});

		test("a resume records held charges beyond the first 100 invoices", async () => {
			const { subscription, invoiceId } = await seedSubscription();
			await kit.pool.query(
				"update invoices set collection_method='SEND_INVOICE', due_date=null where id=$1",
				[invoiceId],
			);
			await kit.internalAdapter.finalizeInvoice(invoiceId);
			await kit.pool.query(
				`insert into invoices
                 select (jsonb_populate_record(null::invoices, to_jsonb(i) || jsonb_build_object(
                     'id', gen_random_uuid(), 'number', 'INV-HELD-' || n,
                     'period_start', i.period_start - n * interval '1 month',
                     'period_end', i.period_end - n * interval '1 month',
                     'payment_token', 'pay_' || gen_random_uuid()))).*
                 from invoices i, generate_series(1, 100) n where i.id = $1`,
				[invoiceId],
			);
			await setStatus(subscription.id, SubscriptionStatus.PAUSED);
			const failed = Object.create(queues.invoice);
			failed.add = async () => {
				throw new Error("queue offline");
			};
			await callResumeSubscription(subscription.id, {
				...queues,
				invoice: failed,
			});
			const pending = await kit.internalAdapter.listPendingPluginHookDeliveries(
				{ limit: 110, collectionBefore: new Date(Date.now() + DAY_MS) },
			);
			expect(new Set(pending.map((row) => row.plugin_id)).size).toBe(101);
		}, 30000);

		test("a lost resume enqueue survives restart and cannot charge changed terms", async () => {
			const { subscription, invoiceId } = await seedSubscription();
			const store = kit.internalAdapter;
			await kit.pool.query(
				"update invoices set collection_method='SEND_INVOICE', due_date=null where id=$1",
				[invoiceId],
			);
			await store.finalizeInvoice(invoiceId);
			await setStatus(subscription.id, SubscriptionStatus.PAUSED);
			const failed = Object.create(queues.invoice);
			failed.add = async () => {
				throw new Error("queue offline");
			};
			await callResumeSubscription(subscription.id, {
				...queues,
				invoice: failed,
			});
			expect((await store.findSubscriptionById(subscription.id))?.status).toBe(
				SubscriptionStatus.ACTIVE,
			);
			const later = new Date(Date.now() + DAY_MS);
			const pending = () =>
				store.listPendingPluginHookDeliveries({
					limit: 10,
					collectionBefore: later,
				});
			expect(
				await store.listPendingPluginHookDeliveries({ limit: 10 }),
			).toEqual([]);
			const [delivery] = await pending();
			if (!delivery) throw new Error("missing resume delivery");
			expect(delivery.hook).toBe("subscription.held_charge");
			expect(await queues.invoice.getJobs(["waiting"])).toHaveLength(0);
			const lostAck = {
				...store,
				completePluginHookDelivery: async () => {
					throw new Error("lost acknowledgement");
				},
			};
			await expect(
				recoverInvoiceCharge(lostAck, queues, delivery, later),
			).rejects.toThrow("lost acknowledgement");
			const [retry] = await pending();
			if (!retry) throw new Error("lost pending delivery");
			await Promise.all([
				recoverInvoiceCharge(store, queues, retry, later),
				recoverInvoiceCharge(store, queues, retry, later),
			]);
			expect(await pending()).toEqual([]);
			const jobs = await queues.invoice.getJobs(["waiting", "delayed"]);
			expect(jobs).toHaveLength(1);
			const [job] = jobs;
			if (!job) throw new Error("missing held charge");
			await setStatus(subscription.id, SubscriptionStatus.CANCELED);
			await handleInvoiceAutoCharge(context, job, store, queues, kit.adapter);
			expect(await store.findPaymentIntentsByInvoice(invoiceId)).toEqual([]);
			await setStatus(subscription.id, SubscriptionStatus.ACTIVE);
			await kit.pool.query(
				"update invoices set amount_due=amount_due-100 where id=$1",
				[invoiceId],
			);
			await handleInvoiceAutoCharge(context, job, store, queues, kit.adapter);
			expect(await store.findPaymentIntentsByInvoice(invoiceId)).toEqual([]);
		});

		test("a failed renewal email enqueue recovers once without starting a payment", async () => {
			const { invoiceId } = await seedSubscription();
			const store = kit.internalAdapter;
			await kit.pool.query(
				"update invoices set collection_method='SEND_INVOICE', due_date=null where id=$1",
				[invoiceId],
			);
			const failed = Object.create(queues.invoice);
			failed.add = async () => {
				throw new Error("redis unavailable");
			};
			await expect(
				handleInvoiceFinalize(
					context,
					invoiceJob({ type: "finalize", data: { invoice_id: invoiceId } }),
					store,
					{ ...queues, email: failed },
					kit.adapter,
					DEFAULT_VERSION,
				),
			).rejects.toThrow("redis unavailable");
			expect((await invoiceRow(invoiceId))?.status).toBe("OPEN");
			const later = new Date(Date.now() + DAY_MS);
			const pending = () =>
				store.listPendingPluginHookDeliveries({
					limit: 10,
					collectionBefore: later,
				});
			expect(
				await store.listPendingPluginHookDeliveries({ limit: 10 }),
			).toEqual([]);
			const [first] = await pending();
			if (!first) throw new Error("lost first-charge work");
			await expect(
				recoverInvoiceCharge(
					store,
					{ ...queues, invoice: failed },
					first,
					later,
				),
			).rejects.toThrow("redis unavailable");
			const [second] = await pending();
			if (!second) throw new Error("lost retry");
			const lostAck = {
				...store,
				completePluginHookDelivery: async () => {
					throw new Error("crash after add");
				},
			};
			await expect(
				recoverInvoiceCharge(lostAck, queues, second, later),
			).rejects.toThrow("crash after add");
			const [third] = await pending();
			if (!third) throw new Error("lost receipt");
			await Promise.all([
				recoverInvoiceCharge(store, queues, third, later),
				recoverInvoiceCharge(store, queues, third, later),
			]);
			expect(await pending()).toEqual([]);
			const jobs = await queues.invoice.getJobs(["waiting", "delayed"]);
			expect(jobs).toHaveLength(1);
			const [job] = jobs;
			if (!job) throw new Error("missing queued charge");
			expect(job.data.type).toBe("auto_charge");
			await handleInvoiceAutoCharge(context, job, store, queues, kit.adapter);
			await handleInvoiceAutoCharge(context, job, store, queues, kit.adapter);
			const emails = await queues.email!.getJobs(["waiting", "delayed"]);
			expect(emails.map((job) => job.data)).toMatchObject([
				{
					type: "invoice.finalized",
					data: { payment_link: expect.stringContaining("/pay/pay_") },
				},
			]);
			expect(await store.findPaymentIntentsByInvoice(invoiceId)).toEqual([]);
		});
		test("a finalize that lands during the re-queue does not add a second charge", async () => {
			const { subscription, invoiceId } = await seedSubscription();
			await kit.pool.query(
				"update invoices set collection_method = 'SEND_INVOICE', due_date = null, period_start = $2, period_end = $3 where id = $1",
				[
					invoiceId,
					new Date(Date.now() - 31 * DAY_MS),
					new Date(Date.now() - DAY_MS),
				],
			);
			const racingInvoiceQueue = Object.create(queues.invoice);
			racingInvoiceQueue.add = async (
				...args: Parameters<InternalQueues["invoice"]["add"]>
			) => {
				const job = await queues.invoice.add(...args);
				const data = args[1];
				if (data.type === "finalize") {
					await kit.internalAdapter.finalizeInvoice(
						stripPrefix(data.data.invoice_id),
					);
				}
				return job;
			};

			await requeueHeldCollection(
				kit.internalAdapter,
				{ ...queues, invoice: racingInvoiceQueue },
				await recordHeldCollection(
					kit.internalAdapter,
					subscription.id,
					"race",
				),
			);

			const jobs = await queues.invoice.getJobs(["waiting", "delayed"]);
			expect(jobs.filter((job) => job.data.type === "finalize").length).toBe(1);
			expect(jobs.filter((job) => job.data.type === "auto_charge")).toEqual([]);
		});

		test("a long pause does not push a held invoice past its grace on resume", async () => {
			const { subscription, invoiceId } = await seedSubscription();
			await kit.internalAdapter.finalizeInvoice(invoiceId);
			const pausedAt = new Date(Date.now() - 25 * DAY_MS);
			const dueDate = new Date(pausedAt.getTime() + 5 * DAY_MS);
			await kit.pool.query("update invoices set due_date = $2 where id = $1", [
				invoiceId,
				dueDate,
			]);
			await kit.pool.query(
				"update subscriptions set status = 'PAUSED', paused_at = $2 where id = $1",
				[stripPrefix(subscription.id), pausedAt],
			);

			await callResumeSubscription(subscription.id);
			await handleInvoiceDunningSweep(
				context,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

			expect((await invoiceRow(invoiceId))?.status).toBe("OPEN");
			const { rows } = await kit.pool.query<{ due_date: Date }>(
				"select due_date from invoices where id = $1",
				[invoiceId],
			);
			const shift = (rows[0]?.due_date.getTime() ?? 0) - dueDate.getTime();
			expect(Math.abs(shift - 25 * DAY_MS)).toBeLessThan(60_000);
		});

		test("paused invoices at the head of the dunning order do not crowd out the rest", async () => {
			const paused = [
				await seedSubscription(),
				await seedSubscription(),
				await seedSubscription(),
			];
			const active = await seedSubscription();
			for (const [index, { subscription, invoiceId }] of [
				...paused,
				active,
			].entries()) {
				await kit.internalAdapter.finalizeInvoice(invoiceId);
				await kit.pool.query(
					"update invoices set due_date = $2 where id = $1",
					[invoiceId, new Date(Date.now() - (40 - index) * DAY_MS)],
				);
				if (index < paused.length) {
					await setStatus(subscription.id, SubscriptionStatus.PAUSED);
				}
			}

			const batch = await kit.internalAdapter.findInvoicesForDunning(
				new Date(),
				2,
			);

			expect(batch.map((invoice) => stripPrefix(invoice.id))).toEqual([
				active.invoiceId,
			]);
		});
	},
);
