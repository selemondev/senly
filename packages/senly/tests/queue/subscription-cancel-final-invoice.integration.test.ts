import {
	CollectionMethod,
	Currency,
	Model,
	Price,
	Product,
	ProrationBehavior,
	SubscriptionStatus,
	UsageAggregation,
} from "@senly/shared";
import type { Job } from "bullmq";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { runWithTransaction } from "@/core/context/transaction";
import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleSubscriptionRenewal } from "@/core/queue/workers/subscriptions";
import {
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;

type InvoiceRow = {
	id: string;
	status: string;
	subtotal: number;
	tax: number;
	total: number;
	amount_due: number;
	created_at: Date;
};

type LineRow = {
	description: string;
	amount: number;
	tax_amount: number;
	period_start: Date;
	period_end: Date;
};

describe.skipIf(skip !== null)(
	"final invoice when a subscription is canceled (real PostgreSQL + Redis)",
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
				prefix: `test-cancel-final-${Math.trunc(process.hrtime()[1]).toString(36)}`,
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

		let seq = 0;
		const next = () => {
			seq += 1;
			return `${Date.now()}-${seq}`;
		};

		const seedProduct = (tax?: number) =>
			kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${next()}`,
					type: Product.SERVICE,
					tax,
				}),
			);

		const seedPrice = (productId: string, unitAmount: number) =>
			kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: productId,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);

		const seedMeteredPrice = async (productId: string, unitAmount: number) => {
			const key = next();
			const meter = await kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `Calls ${key}`,
					slug: `calls_${key.replace("-", "_")}`,
					event_name: `calls.${key}`,
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
					active: true,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: productId,
					meter_id: meter.id,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.METERED,
					pricing_model: Model.PER_UNIT,
					usage_aggregation: UsageAggregation.SUM,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			return { price, eventName: meter.event_name };
		};

		const subscribe = async (
			items: Array<{ price_id: string; quantity: number }>,
		) => {
			const externalId = `ext-${next()}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `cancel-final-${next()}@example.com`,
				first_name: "Njeri",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
				external_id: externalId,
			});
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			return { subscription, externalId };
		};

		const setPeriod = (subscriptionId: string, start: Date, end: Date) =>
			kit.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
				[stripPrefix(subscriptionId), start, end],
			);

		const recordUsage = (
			externalId: string,
			eventName: string,
			quantity: number,
			timestamp: Date,
		) =>
			kit.internalAdapter.createUsageEvent({
				external_customer_id: externalId,
				event_name: eventName,
				properties: { quantity },
				idempotency_key: `usage-${next()}`,
				timestamp,
			});

		const invoicesOf = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<
				Omit<InvoiceRow, "subtotal" | "tax" | "total" | "amount_due"> &
					Record<"subtotal" | "tax" | "total" | "amount_due", string>
			>(
				`select id, status, subtotal, tax, total, amount_due, created_at
				 from invoices where subscription_id = $1 order by created_at`,
				[stripPrefix(subscriptionId)],
			);
			return rows.map((row): InvoiceRow => ({
				...row,
				subtotal: Number(row.subtotal),
				tax: Number(row.tax),
				total: Number(row.total),
				amount_due: Number(row.amount_due),
			}));
		};

		const linesOf = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<
				Omit<LineRow, "amount" | "tax_amount"> &
					Record<"amount" | "tax_amount", string>
			>(
				`select description, amount, tax_amount, period_start, period_end
				 from invoice_line_items where invoice_id = $1 order by amount desc`,
				[invoiceId],
			);
			return rows.map((row): LineRow => ({
				...row,
				amount: Number(row.amount),
				tax_amount: Number(row.tax_amount),
			}));
		};

		const subscriptionRow = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				ended_at: Date | null;
				pending_proration_adjustment: number;
				pending_proration_tax: number;
			}>(
				`select status, ended_at, pending_proration_adjustment::int as pending_proration_adjustment,
				        pending_proration_tax::int as pending_proration_tax
				 from subscriptions where id = $1`,
				[stripPrefix(subscriptionId)],
			);
			return rows[0]!;
		};

		const cancelNow = (subscriptionId: string) =>
			runWithTransaction(kit.adapter, () =>
				kit.internalAdapter.cancelSubscription(subscriptionId, {
					cancel_at_period_end: false,
					prorate: false,
				}),
			);

		const deferUpgrade = async (subscriptionId: string, priceId: string) => {
			await setPeriod(
				subscriptionId,
				new Date(Date.now() - 15 * DAY_MS),
				new Date(Date.now() + 15 * DAY_MS),
			);
			await kit.internalAdapter.updateSubscription(subscriptionId, {
				items: [{ price_id: priceId, quantity: 1 }],
				proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
			});
		};

		test("an immediate cancel bills the period's metered usage on a final invoice", async () => {
			const product = await seedProduct();
			const seat = await seedPrice(product.id, 10_000);
			const { price, eventName } = await seedMeteredPrice(product.id, 100);
			const { subscription, externalId } = await subscribe([
				{ price_id: seat.id, quantity: 1 },
				{ price_id: price.id, quantity: 1 },
			]);
			const periodStart = new Date(Date.now() - 10 * DAY_MS);
			await setPeriod(
				subscription.id,
				periodStart,
				new Date(Date.now() + 20 * DAY_MS),
			);
			await recordUsage(
				externalId,
				eventName,
				7,
				new Date(Date.now() - DAY_MS),
			);

			await cancelNow(subscription.id);

			const row = await subscriptionRow(subscription.id);
			const invoices = await invoicesOf(subscription.id);
			expect(row.status).toBe(SubscriptionStatus.CANCELED);
			expect(invoices).toHaveLength(2);
			const final = invoices[1]!;
			expect(final).toMatchObject({
				status: "DRAFT",
				subtotal: 700,
				tax: 0,
				total: 700,
				amount_due: 700,
			});
			const [line] = await linesOf(final.id);
			expect(line).toMatchObject({ amount: 700 });
			expect(line!.period_start.getTime()).toBe(periodStart.getTime());
			expect(line!.period_end.getTime()).toBe(row.ended_at!.getTime());
		});

		test("a cancel at period end bills the final period's metered usage", async () => {
			const product = await seedProduct(16);
			const { price, eventName } = await seedMeteredPrice(product.id, 100);
			const { subscription, externalId } = await subscribe([
				{ price_id: price.id, quantity: 1 },
			]);
			const periodEnd = new Date(
				Math.floor((Date.now() - 60_000) / 1000) * 1000,
			);
			await setPeriod(
				subscription.id,
				new Date(periodEnd.getTime() - 30 * DAY_MS),
				periodEnd,
			);
			await recordUsage(
				externalId,
				eventName,
				7,
				new Date(periodEnd.getTime() - DAY_MS),
			);
			await kit.internalAdapter.cancelSubscription(subscription.id, {
				cancel_at_period_end: true,
				prorate: true,
			});
			const before = await invoicesOf(subscription.id);

			await handleSubscriptionRenewal(
				context,
				partialFake<Job<SubscriptionJobData>>({
					id: "cancel-final-renewal",
					data: {
						type: "renewal",
						data: {
							subscription_id: subscription.id,
							period_end: periodEnd.toISOString(),
						},
					},
				}),
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

			expect((await subscriptionRow(subscription.id)).status).toBe(
				SubscriptionStatus.CANCELED,
			);
			const after = await invoicesOf(subscription.id);
			expect(after).toHaveLength(before.length + 1);
			expect(after.at(-1)).toMatchObject({
				subtotal: 700,
				tax: 112,
				total: 812,
			});
		});

		test("a deferred upgrade proration is billed when the subscription is canceled", async () => {
			const product = await seedProduct(16);
			const basic = await seedPrice(product.id, 10_000);
			const pro = await seedPrice(product.id, 20_000);
			const { subscription } = await subscribe([
				{ price_id: basic.id, quantity: 1 },
			]);
			await deferUpgrade(subscription.id, pro.id);

			await cancelNow(subscription.id);

			const invoices = await invoicesOf(subscription.id);
			expect(invoices).toHaveLength(2);
			expect(invoices[1]).toMatchObject({
				subtotal: 5000,
				tax: 800,
				total: 5800,
				amount_due: 5800,
			});
			expect(await linesOf(invoices[1]!.id)).toEqual([
				expect.objectContaining({ amount: 5000, tax_amount: 800 }),
			]);
			expect(await subscriptionRow(subscription.id)).toMatchObject({
				status: SubscriptionStatus.CANCELED,
				pending_proration_adjustment: 0,
				pending_proration_tax: 0,
			});
		});

		test("a deferred upgrade proration is billed when a cancel at period end runs", async () => {
			const product = await seedProduct(16);
			const basic = await seedPrice(product.id, 10_000);
			const pro = await seedPrice(product.id, 20_000);
			const { subscription } = await subscribe([
				{ price_id: basic.id, quantity: 1 },
			]);
			await deferUpgrade(subscription.id, pro.id);
			const periodEnd = new Date(
				Math.floor((Date.now() - 60_000) / 1000) * 1000,
			);
			await setPeriod(
				subscription.id,
				new Date(periodEnd.getTime() - 30 * DAY_MS),
				periodEnd,
			);
			await kit.internalAdapter.cancelSubscription(subscription.id, {
				cancel_at_period_end: true,
				prorate: true,
			});

			await handleSubscriptionRenewal(
				context,
				partialFake<Job<SubscriptionJobData>>({
					id: "cancel-final-proration-renewal",
					data: {
						type: "renewal",
						data: {
							subscription_id: subscription.id,
							period_end: periodEnd.toISOString(),
						},
					},
				}),
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

			expect((await invoicesOf(subscription.id)).at(-1)).toMatchObject({
				subtotal: 5000,
				tax: 800,
				total: 5800,
			});
			expect(await subscriptionRow(subscription.id)).toMatchObject({
				status: SubscriptionStatus.CANCELED,
				pending_proration_adjustment: 0,
				pending_proration_tax: 0,
			});
		});

		test("a deferred downgrade credit reduces the draft invoice on cancel instead of reaching the customer balance", async () => {
			const product = await seedProduct(16);
			const basic = await seedPrice(product.id, 10_000);
			const pro = await seedPrice(product.id, 20_000);
			const { subscription } = await subscribe([
				{ price_id: pro.id, quantity: 1 },
			]);
			await deferUpgrade(subscription.id, basic.id);
			const [first] = await invoicesOf(subscription.id);
			expect(first!.status).toBe("DRAFT");

			await cancelNow(subscription.id);

			const invoices = await invoicesOf(subscription.id);
			expect(invoices).toHaveLength(1);
			expect(invoices[0]!.amount_due).toBe(first!.amount_due - 5800);
			const { rows: credits } = await kit.pool.query<{
				type: string;
				amount: number;
			}>(
				"select type, amount from customer_balance_transactions where subscription_id = $1 and type = 'PRORATION_CREDIT'",
				[stripPrefix(subscription.id)],
			);
			expect(credits).toEqual([]);
			expect(await subscriptionRow(subscription.id)).toMatchObject({
				status: SubscriptionStatus.CANCELED,
				pending_proration_adjustment: 0,
				pending_proration_tax: 0,
			});
		});

		test.each([
			{
				label: "paid",
				sql: "status = 'PAID', amount_due = 0, amount_paid = total",
			},
			{
				label: "finalized unpaid",
				sql: "status = 'OPEN', finalized_at = now(), number = 'T-' || right(replace(id::text, '-', ''), 16)",
			},
		])(
			"a deferred downgrade offsets a $label invoice on cancel and only paid funds reach the balance",
			async ({ label, sql }) => {
				const product = await seedProduct(16);
				const basic = await seedPrice(product.id, 10_000);
				const pro = await seedPrice(product.id, 20_000);
				const { subscription } = await subscribe([
					{ price_id: pro.id, quantity: 1 },
				]);
				await deferUpgrade(subscription.id, basic.id);
				await kit.pool.query(
					`update invoices set ${sql} where subscription_id = $1`,
					[stripPrefix(subscription.id)],
				);
				const before = await invoicesOf(subscription.id);

				await cancelNow(subscription.id);

				const { rows: credits } = await kit.pool.query<{
					type: string;
					amount: number;
				}>(
					"select type, amount from customer_balance_transactions where subscription_id = $1 and type = 'PRORATION_CREDIT'",
					[stripPrefix(subscription.id)],
				);
				expect(credits).toEqual(
					label === "paid" ? [{ type: "PRORATION_CREDIT", amount: 5800 }] : [],
				);
				expect(await subscriptionRow(subscription.id)).toMatchObject({
					status: SubscriptionStatus.CANCELED,
					pending_proration_adjustment: 0,
					pending_proration_tax: 0,
				});
				const after = await invoicesOf(subscription.id);
				if (label === "paid") {
					expect(after).toEqual(before);
				} else {
					expect(after).toHaveLength(1);
					expect(after[0]!.amount_due).toBe(before[0]!.amount_due - 5800);
				}
			},
		);
	},
);
