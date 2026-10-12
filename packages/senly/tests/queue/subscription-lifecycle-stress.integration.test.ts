import {
	CollectionMethod,
	Currency,
	Discount,
	DiscountDuration,
	InvoiceStatus,
	PaymentIntentStatus,
	PaymentProviders,
	Price,
	Product,
	ProrationBehavior,
	SubscriptionStatus,
} from "@senly/shared";
import { type Job, Worker } from "bullmq";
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
import { quantizeToShillingMinorUnits } from "@/core/payments/money-scale";
import { enqueueSubscriptionRenewal } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handlePaymentCallbackDurable,
	handleSubscriptionRenewal,
} from "@/core/queue/workers/worker";
import {
	discountCreateRequestSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;

describe.skipIf(skip !== null)(
	"subscription lifecycle under stress (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-sub-stress-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			// SAFETY: the handlers under test read only these context fields.
			context = {
				options: { version: DEFAULT_VERSION },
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
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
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

		afterEach(() => {
			vi.useRealTimers();
		});

		let seq = 0;
		const seedCustomer = async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `stress-${seq}-${Date.now()}@example.com`,
				first_name: "Wanjiku",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				phone_number: customer.phone_number ?? "+254700000000",
				provider: PaymentProviders.DARAJA,
			});
			return { customer, method };
		};

		const seedPrice = async (unitAmount: number, tax = 0) => {
			seq += 1;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Stress plan ${seq}-${Date.now()}`,
					type: Product.SERVICE,
					tax: tax > 0 ? tax : undefined,
				}),
			);
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
		};

		const pay = async (invoiceId: string, resultCode: number) => {
			const invoice = await kit.internalAdapter.findInvoiceById(invoiceId);
			if (!invoice) throw new Error(`invoice ${invoiceId} not found`);
			await kit.pool.query(
				"update payment_intents set status = 'CANCELED', canceled_at = now() where invoice_id = $1 and status in ('REQUIRES_CONFIRMATION', 'REQUIRES_ACTION')",
				[stripPrefix(invoice.id)],
			);
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: invoice.amount_due,
				currency: Currency.KES,
				phone_number: invoice.customer_phone ?? "+254700000000",
				customer_id: invoice.customer_id,
				provider: PaymentProviders.DARAJA,
				invoice_id: invoice.id,
				subscription_id: invoice.subscription_id ?? undefined,
			});
			const intentId = stripPrefix(intent.id);
			await kit.pool.query(
				"update payment_intents set status = $2 where id = $1",
				[intentId, PaymentIntentStatus.PROCESSING],
			);
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[stripPrefix(invoice.id), intentId],
			);
			await handlePaymentCallbackDurable(
				{
					provider: PaymentProviders.DARAJA,
					provider_account_id: "600000",
					payment_intent_id: intentId,
					provider_transaction_id: `ws_CO_${intentId}`,
					provider_event_id: `EVT_${intentId}`,
					provider_event_payload_hash: `hash_${intentId}`,
					result_code: resultCode,
					result_description:
						resultCode === 0 ? "Success" : "Request cancelled",
					amount: quantizeToShillingMinorUnits(invoice.amount_due),
					raw_callback: {},
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);
		};

		const subscriptionRow = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				current_period_end: Date;
			}>("select status, current_period_end from subscriptions where id = $1", [
				stripPrefix(subscriptionId),
			]);
			return rows[0];
		};

		const invoicesOf = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				id: string;
				status: string;
				total: number;
				amount_due: number;
			}>(
				"select id, status, total, amount_due from invoices where subscription_id = $1 order by created_at",
				[stripPrefix(subscriptionId)],
			);
			return rows;
		};

		test("paying the first invoice activates an auto-charge subscription", async () => {
			const { customer, method } = await seedCustomer();
			const price = await seedPrice(25_000);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: stripPrefix(customer.id),
				payment_method_id: stripPrefix(method.id),
				items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				cancel_at_period_end: false,
			});
			expect(subscription.status).toBe(SubscriptionStatus.INCOMPLETE);
			const [first] = await invoicesOf(subscription.id);

			await pay(first!.id, 0);

			expect((await invoicesOf(subscription.id))[0]?.status).toBe(
				InvoiceStatus.PAID,
			);
			expect((await subscriptionRow(subscription.id))?.status).toBe(
				SubscriptionStatus.ACTIVE,
			);
			const due = await kit.internalAdapter.findSubscriptionsDueForRenewal(
				new Date(Date.now() + 40 * DAY_MS),
			);
			expect(due.map((row) => row.id)).toContain(subscription.id);
		});

		test("an auto-charge subscription whose first invoice is free starts ACTIVE", async () => {
			const { customer, method } = await seedCustomer();
			const price = await seedPrice(25_000);
			const discount = await kit.internalAdapter.createDiscount(
				discountCreateRequestSchema.parse({
					code: `FREE${Date.now()}`,
					type: Discount.PERCENTAGE,
					value: 100,
					minimum_amount: 0,
					maximum_discount_amount: 0,
					duration: DiscountDuration.ONCE,
					applies_to_all_products: true,
					applies_to_all_prices: true,
				}),
			);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: stripPrefix(customer.id),
				payment_method_id: stripPrefix(method.id),
				items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				cancel_at_period_end: false,
				discount_id: stripPrefix(discount.id),
			});

			const [first] = await invoicesOf(subscription.id);
			expect(first?.total).toBe(0);
			expect(subscription.status).toBe(SubscriptionStatus.ACTIVE);
			expect((await subscriptionRow(subscription.id))?.status).toBe(
				SubscriptionStatus.ACTIVE,
			);
		});

		test("concurrent item replacements leave exactly one item set", async () => {
			const { customer } = await seedCustomer();
			const prices = await Promise.all(
				Array.from({ length: 20 }, (_, index) =>
					seedPrice(1_000 * (index + 1)),
				),
			);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: stripPrefix(customer.id),
				items: [{ price_id: stripPrefix(prices[0]!.id), quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});

			await Promise.allSettled(
				prices.map((price) =>
					kit.internalAdapter.updateSubscription(stripPrefix(subscription.id), {
						items: [{ price_id: stripPrefix(price.id), quantity: 2 }],
						proration_behavior: ProrationBehavior.NONE,
					}),
				),
			);

			const { rows } = await kit.pool.query<{ count: string }>(
				"select count(*) from subscription_items where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(Number(rows[0]?.count)).toBe(1);
		});

		test("concurrent quantity changes prorate only the net change", async () => {
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(new Date("2026-03-16T00:00:00.000Z"));
			const { customer } = await seedCustomer();
			const price = await seedPrice(10_000);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: stripPrefix(customer.id),
				items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			await kit.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
				[
					stripPrefix(subscription.id),
					new Date("2026-03-01T00:00:00.000Z"),
					new Date("2026-03-31T00:00:00.000Z"),
				],
			);
			const itemId = stripPrefix(subscription.items[0]!.id);

			const results = await Promise.allSettled(
				Array.from({ length: 20 }, (_, index) =>
					kit.internalAdapter.updateSubscriptionItem(itemId, {
						quantity: index + 2,
						proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
					}),
				),
			);

			expect(results.every((result) => result.status === "fulfilled")).toBe(
				true,
			);
			const { rows } = await kit.pool.query<{
				quantity: number;
				pending_proration_adjustment: number;
			}>(
				`select i.quantity, s.pending_proration_adjustment
				   from subscription_items i join subscriptions s on s.id = i.subscription_id
				  where s.id = $1`,
				[stripPrefix(subscription.id)],
			);
			expect(rows).toHaveLength(1);
			expect(rows[0]!.pending_proration_adjustment).toBe(
				(rows[0]!.quantity - 1) * 5_000,
			);
		});

		const switchFromTaxedPlan = async (
			toAmount: number,
			behavior: ProrationBehavior,
		) => {
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(new Date("2026-03-16T00:00:00.000Z"));
			const { customer } = await seedCustomer();
			const taxed = await seedPrice(10_000, 16);
			const untaxed = await seedPrice(toAmount);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: stripPrefix(customer.id),
				items: [{ price_id: stripPrefix(taxed.id), quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			const subscriptionId = stripPrefix(subscription.id);
			await kit.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
				[
					subscriptionId,
					new Date("2026-03-01T00:00:00.000Z"),
					new Date("2026-03-31T00:00:00.000Z"),
				],
			);
			// The fake clock gives the proration invoice the same created_at as the
			// signup invoice; date the signup invoice to its period so ordering is not
			// left to the random invoice number.
			await kit.pool.query(
				"update invoices set status = 'PAID', amount_paid = total, amount_due = 0, period_start = $2, created_at = $2 where subscription_id = $1",
				[subscriptionId, new Date("2026-03-01T00:00:00.000Z")],
			);
			await kit.internalAdapter.updateSubscription(subscriptionId, {
				items: [{ price_id: stripPrefix(untaxed.id), quantity: 1 }],
				proration_behavior: behavior,
			});
			return subscriptionId;
		};

		const invoiceTotals = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				description: string | null;
				subtotal: number;
				tax: number;
				total: number;
				line_tax: number;
			}>(
				`select i.description, i.subtotal, i.tax, i.total,
				        (select coalesce(sum(tax_amount), 0)::int from invoice_line_items l where l.invoice_id = i.id) as line_tax
				   from invoices i where i.subscription_id = $1 order by i.created_at, i.number`,
				[subscriptionId],
			);
			return rows;
		};

		test("an invoiced upgrade from a taxed plan to an untaxed plan bills the net difference", async () => {
			const subscriptionId = await switchFromTaxedPlan(
				20_000,
				ProrationBehavior.ALWAYS_INVOICE,
			);

			const proration = (await invoiceTotals(subscriptionId)).at(-1);
			expect(proration?.description).toBe("Proration adjustment");
			expect(proration?.total).toBe(10_000 - 5_000 - 800);
			expect(proration?.tax).toBeGreaterThanOrEqual(0);
			expect(proration?.tax).toBe(proration?.line_tax);
		});

		test("a deferred downgrade credit from a taxed plan renews onto an untaxed plan", async () => {
			const subscriptionId = await switchFromTaxedPlan(
				2_000,
				ProrationBehavior.CREATE_PRORATIONS,
			);
			vi.setSystemTime(new Date("2026-03-31T00:01:00.000Z"));

			await kit.internalAdapter.advanceSubscriptionPeriod(subscriptionId);
			await kit.internalAdapter.createRenewalInvoice(subscriptionId);

			const renewal = (await invoiceTotals(subscriptionId)).at(-1);
			const { rows } = await kit.pool.query<{ gross: number }>(
				"select (pending_proration_adjustment + pending_proration_tax)::int as gross from subscriptions where id = $1",
				[subscriptionId],
			);
			expect(renewal?.total).toBe(0);
			expect(renewal?.tax).toBeGreaterThanOrEqual(0);
			expect(renewal?.tax).toBe(renewal?.line_tax);
			expect(rows[0]?.gross).toBe(-(5_000 + 800 - 1_000) + 2_000);
		});

		const drainRenewals = async (workerCount: number, concurrency: number) => {
			const workers = Array.from(
				{ length: workerCount },
				() =>
					new Worker<SubscriptionJobData>(
						queues.subscription.name,
						async (job: Job<SubscriptionJobData>) => {
							if (job.data.type !== "renewal") return;
							await handleSubscriptionRenewal(
								context,
								job,
								kit.internalAdapter,
								queues,
								kit.adapter,
								DEFAULT_VERSION,
							);
						},
						{ connection: redis.connection, concurrency },
					),
			);
			const drained = workers.map((worker) => {
				const { promise, resolve } = Promise.withResolvers<void>();
				worker.once("drained", () => resolve());
				return { promise, resolve };
			});
			const pending = await queues.subscription.getJobCounts(
				"waiting",
				"prioritized",
			);
			if ((pending.waiting ?? 0) + (pending.prioritized ?? 0) === 0) {
				for (const entry of drained) entry.resolve();
			}
			await Promise.all(drained.map((entry) => entry.promise));
			await Promise.all(workers.map((worker) => worker.close()));
		};

		const sweepDueRenewals = async () => {
			const due = await kit.internalAdapter.findSubscriptionsDueForRenewal(
				new Date(),
			);
			for (const subscription of due.slice(0, 100)) {
				await enqueueSubscriptionRenewal(queues, {
					subscription_id: subscription.id,
					period_end: new Date(
						subscription.current_period_end * 1000,
					).toISOString(),
				});
			}
			return due.length;
		};

		test("1,000 subscriptions due at once renew exactly once under concurrent workers and duplicate sweeps", async () => {
			const price = await seedPrice(12_345, 16);
			const ids: string[] = [];
			for (let batch = 0; batch < 20; batch += 1) {
				const created = await Promise.all(
					Array.from({ length: 50 }, async () => {
						const { customer } = await seedCustomer();
						const subscription = await kit.internalAdapter.createSubscription({
							customer_id: stripPrefix(customer.id),
							items: [{ price_id: stripPrefix(price.id), quantity: 2 }],
							collection_method: CollectionMethod.SEND_INVOICE,
							days_until_due: 7,
							cancel_at_period_end: false,
						});
						return stripPrefix(subscription.id);
					}),
				);
				ids.push(...created);
			}
			const periodStart = new Date(Date.now() - 31 * DAY_MS);
			const periodEnd = new Date(Date.now() - DAY_MS);
			await kit.pool.query(
				"update subscriptions set current_period_start = $1, current_period_end = $2, billing_cycle_anchor = $1",
				[periodStart, periodEnd],
			);
			await kit.pool.query(
				"update invoices set period_start = $1, period_end = $2",
				[periodStart, periodEnd],
			);

			for (let sweep = 0; sweep < 40; sweep += 1) {
				const [due] = await Promise.all([
					sweepDueRenewals(),
					sweepDueRenewals(),
				]);
				if (due === 0) break;
				await drainRenewals(2, 20);
			}

			const { rows } = await kit.pool.query<{
				id: string;
				current_period_start: Date;
				invoices: number;
				renewal_total: number;
			}>(
				`select s.id, s.current_period_start,
				        (select count(*)::int from invoices i where i.subscription_id = s.id) as invoices,
				        (select coalesce(sum(i.total), 0)::int from invoices i
				          where i.subscription_id = s.id and i.period_start = s.current_period_start) as renewal_total
				   from subscriptions s`,
			);
			expect(rows).toHaveLength(ids.length);
			expect(
				rows.filter(
					(row) =>
						row.invoices !== 2 ||
						row.current_period_start.getTime() !== periodEnd.getTime() ||
						row.renewal_total !== 24_690 + 3_950,
				),
			).toEqual([]);
			expect(await sweepDueRenewals()).toBe(0);
		}, 240_000);

		test("a subscription recovered after its period ended is renewed without waiting out the retained job", async () => {
			const { customer, method } = await seedCustomer();
			const price = await seedPrice(30_000);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: stripPrefix(customer.id),
				payment_method_id: stripPrefix(method.id),
				items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				cancel_at_period_end: false,
			});
			const subscriptionId = stripPrefix(subscription.id);
			const periodStart = new Date(
				Math.floor((Date.now() - 32 * DAY_MS) / 1000) * 1000,
			);
			const periodEnd = new Date(
				Math.floor((Date.now() - 2 * DAY_MS) / 1000) * 1000,
			);
			await kit.pool.query(
				`update subscriptions set status = 'PAST_DUE', current_period_start = $2,
				        current_period_end = $3, billing_cycle_anchor = $2 where id = $1`,
				[subscriptionId, periodStart, periodEnd],
			);
			await kit.pool.query(
				"update invoices set period_start = $2, period_end = $3 where subscription_id = $1",
				[subscriptionId, periodStart, periodEnd],
			);
			const [open] = await invoicesOf(subscription.id);

			await sweepDueRenewals();
			await enqueueSubscriptionRenewal(queues, {
				subscription_id: subscription.id,
				period_end: periodEnd.toISOString(),
			});
			await drainRenewals(1, 1);

			await pay(open!.id, 0);
			expect((await subscriptionRow(subscription.id))?.status).toBe(
				SubscriptionStatus.ACTIVE,
			);
			await sweepDueRenewals();
			await drainRenewals(1, 1);

			expect(
				(await subscriptionRow(subscription.id))?.current_period_end.getTime(),
			).toBeGreaterThan(Date.now());
			expect(await invoicesOf(subscription.id)).toHaveLength(2);
		});
	},
);
