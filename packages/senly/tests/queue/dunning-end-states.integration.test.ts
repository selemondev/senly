import { setDefaultTimeout } from "bun:test";

import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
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

import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleInvoiceAutoCharge } from "@/core/queue/workers/invoices";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import {
	enqueueDueSubscriptionDunning,
	handleSubscriptionDunning,
} from "@/core/queue/workers/subscriptions";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import { resolveDunningConfig } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	InvoiceJobData,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();
const MAX_ATTEMPTS = 4;
const AMOUNT = 40_000;
const OVER_LIMIT = 25_000_100;

describe.skipIf(skip !== null)(
	"dunning end states (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(90_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				email: true,
				connection: redis.connection,
				prefix: `test-dunning-end-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentContext>({
				options: { version: DEFAULT_VERSION },
				dunning: resolveDunningConfig({
					retryHours: { start: 0, end: 24 },
					spreadMinutes: 0,
				}),
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: createTestPaymentRegistry(),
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

		afterEach(() => vi.useRealTimers());
		const advanceToCheckpoint = async (invoiceId: string) => {
			const state =
				await kit.internalAdapter.findInvoiceDunningState(invoiceId);
			if (
				state?.next_payment_attempt &&
				state.next_payment_attempt.getTime() > Date.now()
			) {
				if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ["Date"] });
				vi.setSystemTime(state.next_payment_attempt);
			}
		};
		let seq = 0;
		const seedSubscription = async (
			status: SubscriptionStatus,
			options: {
				amount?: number;
				autoAdvance?: boolean;
				phone?: boolean;
				paymentMethod?: boolean;
			} = {},
		) => {
			seq += 1;
			const amount = options.amount ?? AMOUNT;
			const phone = `+2547${String(seq).padStart(8, "0")}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `dunning-end-${Date.now()}-${seq}@example.com`,
				first_name: "Akinyi",
				phone_number: phone,
			});
			const method = options.paymentMethod
				? await kit.internalAdapter.createPaymentMethod({
						customer_id: customer.id,
						payer: { type: "phone", value: phone },
						provider: "DARAJA",
					})
				: null;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Dunning end plan ${Date.now()}-${seq}`,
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
			const subscriptionInput: Parameters<
				typeof kit.internalAdapter.createSubscription
			>[0] = {
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			};
			if (method) {
				subscriptionInput.payment_method_id = stripPrefix(method.id);
			}
			const subscription =
				await kit.internalAdapter.createSubscription(subscriptionInput);
			const subscriptionId = stripPrefix(subscription.id);
			await kit.pool.query(
				`update subscriptions
				   set status = $2, collection_method = 'SEND_INVOICE', days_until_due = null
				 where id = $1`,
				[subscriptionId, status],
			);
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from invoices where subscription_id = $1",
				[subscriptionId],
			);
			const invoiceId = rows[0]?.id;
			if (!invoiceId) throw new Error("the subscription has no invoice");
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', collection_method = 'SEND_INVOICE', due_date = null,
				       subtotal = $2, total = $2, amount_due = $2, auto_advance = $3,
				       finalized_at = now(), updated_at = now(),
				       number = 'T-' || right(replace(id::text, '-', ''), 16)
				 where id = $1`,
				[invoiceId, amount, options.autoAdvance ?? true],
			);
			if (options.phone === false) {
				await kit.pool.query(
					"update customers set phone_number = null where id = $1",
					[stripPrefix(customer.id)],
				);
			}
			return { customer, subscriptionId, invoiceId };
		};

		const seedProcessingIntent = async (
			customer: { id: string; phone_number?: string | null },
			subscriptionId: string,
			invoiceId: string,
		) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: AMOUNT,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoiceId,
				subscription_id: subscriptionId,
			});
			await kit.pool.query(
				"update payment_intents set status = $2 where id = $1",
				[stripPrefix(intent.id), PaymentIntentStatus.PROCESSING],
			);
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[invoiceId, stripPrefix(intent.id)],
			);
			return stripPrefix(intent.id);
		};

		const declinedCallback = (intentId: string) =>
			handlePaymentCallbackDurable(
				{
					provider: "DARAJA",
					provider_account_id: "600000",
					payment_intent_id: intentId,
					provider_transaction_id: `ws_CO_${intentId}`,
					provider_event_id: `EVT_${intentId}`,
					provider_event_payload_hash: `hash_${intentId}`,
					result_code: 1032,
					result_description: "Request cancelled",
					amount: AMOUNT,
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);

		const autoCharge = (invoiceId: string) =>
			handleInvoiceAutoCharge(
				context,
				// SAFETY: the auto-charge handler reads only the job id and data.
				{
					id: `end-auto-charge-${invoiceId}`,
					data: { type: "auto_charge", data: { invoice_id: invoiceId } },
				} as Job<InvoiceJobData>,
				kit.internalAdapter,
				queues,
				kit.adapter,
				undefined,
			);

		const dunningJobsOf = async (invoiceId: string) =>
			(await queues.subscription.getJobs(["waiting", "delayed"])).filter(
				(job) =>
					job.data.type === "dunning" &&
					stripPrefix(job.data.data.invoice_id) === invoiceId,
			);

		const runQueuedDunning = async (
			invoiceId: string,
			attempt: number,
			runContext: PaymentContext = context,
		) => {
			const jobs = await dunningJobsOf(invoiceId);
			expect(
				jobs.map((job) =>
					job.data.type === "dunning" ? job.data.data.attempt : null,
				),
			).toEqual([attempt]);
			const [job] = jobs;
			if (!job) throw new Error("expected a queued dunning job");
			await advanceToCheckpoint(invoiceId);
			await handleSubscriptionDunning(
				runContext,
				job,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);
			await job.remove();
		};

		const subscriptionStatus = async (subscriptionId: string) =>
			(
				await kit.pool.query<{ status: string }>(
					"select status from subscriptions where id = $1",
					[subscriptionId],
				)
			).rows[0]?.status;

		const invoiceRow = async (invoiceId: string) =>
			(
				await kit.pool.query<{
					status: string;
					attempt_count: number;
					auto_advance: boolean;
				}>(
					"select status, attempt_count, auto_advance from invoices where id = $1",
					[invoiceId],
				)
			).rows[0];

		const events = async (objectId: string, type: string) =>
			(
				await kit.pool.query<{
					data: {
						error?: { code: string };
						previous_attributes?: { status?: string };
					};
				}>("select data from events where object_id = $1 and type = $2", [
					objectId,
					type,
				])
			).rows;

		const intentCount = async (invoiceId: string) =>
			(
				await kit.pool.query(
					"select 1 from payment_intents where invoice_id = $1",
					[invoiceId],
				)
			).rowCount;

		const autoChargeJobsOf = async (invoiceId: string) =>
			(
				await queues.invoice.getJobs([
					"waiting",
					"delayed",
					"prioritized",
					"active",
				])
			).filter(
				(job) =>
					job.data.type === "auto_charge" &&
					stripPrefix(job.data.data.invoice_id) === invoiceId,
			);

		test("a TRIALING subscription whose first invoice is refused at trial end moves to PAST_DUE from TRIALING", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.TRIALING, {
				amount: OVER_LIMIT,
				paymentMethod: true,
			});

			await autoCharge(seeded.invoiceId);

			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			const updates = await events(
				seeded.subscriptionId,
				"subscription.updated",
			);
			expect(updates.map((row) => row.data.previous_attributes)).toEqual([
				{ status: SubscriptionStatus.TRIALING },
			]);
			expect(
				(await events(seeded.invoiceId, "invoice.payment_failed")).map(
					(row) => row.data.error?.code,
				),
			).toEqual(["PAYMENT_AMOUNT_EXCEEDS_LIMIT"]);
			expect(await intentCount(seeded.invoiceId)).toBe(0);
		});

		test("an invoice with auto_advance off and a declined manual payment runs attempts 2 to 4 without auto-charge or STK, then ends UNPAID and UNCOLLECTIBLE with no dunning job left", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.ACTIVE, {
				autoAdvance: false,
			});
			const intentId = await seedProcessingIntent(
				seeded.customer,
				seeded.subscriptionId,
				seeded.invoiceId,
			);

			await declinedCallback(intentId);

			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			expect((await invoiceRow(seeded.invoiceId))?.attempt_count).toBe(1);

			for (const attempt of [2, 3, 4]) {
				await runQueuedDunning(seeded.invoiceId, attempt);
				expect(await invoiceRow(seeded.invoiceId)).toMatchObject({
					status: InvoiceStatus.OPEN,
					attempt_count: attempt,
					auto_advance: false,
				});
				expect(await autoChargeJobsOf(seeded.invoiceId)).toEqual([]);
				expect(await intentCount(seeded.invoiceId)).toBe(1);
				expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
					SubscriptionStatus.PAST_DUE,
				);
			}

			await runQueuedDunning(seeded.invoiceId, MAX_ATTEMPTS + 1);

			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.UNPAID,
			);
			expect((await invoiceRow(seeded.invoiceId))?.status).toBe(
				InvoiceStatus.UNCOLLECTIBLE,
			);
			expect(await dunningJobsOf(seeded.invoiceId)).toEqual([]);
			expect(await autoChargeJobsOf(seeded.invoiceId)).toEqual([]);
			expect(await intentCount(seeded.invoiceId)).toBe(1);
		});

		test("a customer without a phone number is refused with NO_PAYMENT_METHOD, the job completes, and the subscription reaches UNPAID after the retry schedule", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.ACTIVE, {
				phone: false,
			});

			await expect(autoCharge(seeded.invoiceId)).resolves.toBeUndefined();

			expect(
				(await events(seeded.invoiceId, "invoice.payment_failed")).map(
					(row) => row.data.error?.code,
				),
			).toEqual(["NO_PAYMENT_METHOD"]);
			expect(await invoiceRow(seeded.invoiceId)).toMatchObject({
				status: InvoiceStatus.OPEN,
				attempt_count: MAX_ATTEMPTS,
				auto_advance: false,
			});
			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			expect(await intentCount(seeded.invoiceId)).toBe(0);

			await runQueuedDunning(seeded.invoiceId, MAX_ATTEMPTS + 1);

			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.UNPAID,
			);
			expect((await invoiceRow(seeded.invoiceId))?.status).toBe(
				InvoiceStatus.UNCOLLECTIBLE,
			);
			expect(await dunningJobsOf(seeded.invoiceId)).toEqual([]);
			expect(await intentCount(seeded.invoiceId)).toBe(0);
		});

		const endingWith = (
			endAction: "UNPAID" | "CANCEL" | "PAST_DUE",
		): PaymentContext => ({
			...context,
			dunning: resolveDunningConfig({
				retryHours: { start: 0, end: 24 },
				spreadMinutes: 0,
				endAction,
			}),
		});

		const exhaustRetries = async (
			endAction: "UNPAID" | "CANCEL" | "PAST_DUE",
		) => {
			const seeded = await seedSubscription(SubscriptionStatus.ACTIVE, {
				phone: false,
			});
			await autoCharge(seeded.invoiceId);
			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			await runQueuedDunning(
				seeded.invoiceId,
				MAX_ATTEMPTS + 1,
				endingWith(endAction),
			);
			return seeded;
		};

		test("with the end action set to CANCEL, the last failed retry cancels the subscription and marks its open invoice uncollectible", async () => {
			const seeded = await exhaustRetries("CANCEL");

			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.CANCELED,
			);
			expect((await invoiceRow(seeded.invoiceId))?.status).toBe(
				InvoiceStatus.UNCOLLECTIBLE,
			);
			expect(
				await events(seeded.subscriptionId, "subscription.canceled"),
			).toHaveLength(1);
			expect(await dunningJobsOf(seeded.invoiceId)).toEqual([]);
		});

		test("with the end action set to UNPAID, the last failed retry marks the subscription UNPAID and its invoice uncollectible", async () => {
			const seeded = await exhaustRetries("UNPAID");

			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.UNPAID,
			);
			expect((await invoiceRow(seeded.invoiceId))?.status).toBe(
				InvoiceStatus.UNCOLLECTIBLE,
			);
			expect(
				await events(seeded.subscriptionId, "subscription.canceled"),
			).toEqual([]);
		});

		test("with the end action set to PAST_DUE, the last failed retry leaves the subscription PAST_DUE with its invoice OPEN and no further retry", async () => {
			const seeded = await exhaustRetries("PAST_DUE");
			const pastDue = endingWith("PAST_DUE");

			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			const { rows } = await kit.pool.query<{
				status: string;
				next_payment_attempt: Date | null;
			}>("select status, next_payment_attempt from invoices where id = $1", [
				seeded.invoiceId,
			]);
			expect(rows).toEqual([
				{ status: InvoiceStatus.OPEN, next_payment_attempt: null },
			]);
			expect(await dunningJobsOf(seeded.invoiceId)).toEqual([]);

			await enqueueDueSubscriptionDunning(
				kit.internalAdapter,
				queues,
				10,
				pastDue.dunning,
			);
			expect(await dunningJobsOf(seeded.invoiceId)).toEqual([]);

			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			expect((await invoiceRow(seeded.invoiceId))?.status).toBe(
				InvoiceStatus.OPEN,
			);
			expect(await autoChargeJobsOf(seeded.invoiceId)).toEqual([]);
			expect(await intentCount(seeded.invoiceId)).toBe(0);
		});

		test("an OPEN invoice with nothing due queues no dunning job from the sweep or from a running dunning job", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			await kit.pool.query(
				`update invoices set attempt_count = 1, amount_due = 0,
				        next_payment_attempt = now() - interval '1 minute'
				  where id = $1`,
				[seeded.invoiceId],
			);

			expect(
				await enqueueDueSubscriptionDunning(
					kit.internalAdapter,
					queues,
					10,
					context.dunning,
				),
			).toMatchObject({ due: 0 });
			expect(await dunningJobsOf(seeded.invoiceId)).toEqual([]);

			await handleSubscriptionDunning(
				context,
				// SAFETY: the dunning handler reads only the job id and data.
				{
					id: "dunning-nothing-due",
					data: {
						type: "dunning",
						data: {
							subscription_id: seeded.subscriptionId,
							invoice_id: seeded.invoiceId,
							attempt: 2,
							max_attempts: MAX_ATTEMPTS,
						},
					},
				} as Job<SubscriptionJobData>,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

			expect(await dunningJobsOf(seeded.invoiceId)).toEqual([]);
			expect(await autoChargeJobsOf(seeded.invoiceId)).toEqual([]);
			expect((await invoiceRow(seeded.invoiceId))?.attempt_count).toBe(1);
			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);

			await kit.pool.query(
				"update invoices set amount_due = $2 where id = $1",
				[seeded.invoiceId, AMOUNT],
			);
			expect(
				await enqueueDueSubscriptionDunning(
					kit.internalAdapter,
					queues,
					10,
					context.dunning,
				),
			).toMatchObject({ due: 1 });
			expect(await dunningJobsOf(seeded.invoiceId)).toHaveLength(1);
		});
	},
);
