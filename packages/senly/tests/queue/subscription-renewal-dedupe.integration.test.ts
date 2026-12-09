import { CollectionMethod, Currency, Price, Product } from "@senly/shared";
import type { Job } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleSubscriptionRenewal } from "@/core/queue/workers/subscriptions";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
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

describe.skipIf(skip !== null)(
	"renewal invoice dedupe (real PostgreSQL + Redis)",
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
				prefix: `test-renewal-dedupe-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentContext>({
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
			await queues.subscription.obliterate({ force: true });
		});

		const seedActiveWithPeriodInvoice = async (
			periodInvoiceStatus: "OPEN" | "VOID",
		) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `renewal-dedupe-${Date.now()}@example.com`,
				first_name: "Achieng",
				phone_number: "+254712345678",
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Renewal dedupe plan ${Date.now()}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 25_000,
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
			const key = stripPrefix(subscription.id);
			const periodStart = new Date(
				Math.floor((Date.now() - 40 * DAY_MS) / 1000) * 1000,
			);
			const periodEnd = new Date(
				Math.floor((Date.now() - 10 * DAY_MS) / 1000) * 1000,
			);
			await kit.pool.query(
				"update subscriptions set status = 'ACTIVE', current_period_start = $2, current_period_end = $3 where id = $1",
				[key, periodStart, periodEnd],
			);
			await kit.pool.query(
				"update invoices set period_start = $2, period_end = $3 where subscription_id = $1",
				[key, periodStart, periodEnd],
			);
			await kit.pool.query(
				`insert into invoices (currency, id, number, customer_id, subscription_id, status, period_start, period_end, updated_at)
				 values ('KES', gen_random_uuid(), $1, $2, $3, $4, $5, $6, now())`,
				[
					`INV-DEDUPE-${Date.now().toString(36).slice(-6)}`,
					stripPrefix(customer.id),
					key,
					periodInvoiceStatus,
					periodEnd,
					new Date(periodEnd.getTime() + 30 * DAY_MS),
				],
			);
			await queues.subscription.obliterate({ force: true });
			return { subscriptionId: subscription.id, key, periodEnd };
		};

		const runRenewal = (subscriptionId: string, periodEnd: Date) => {
			// SAFETY: handleSubscriptionRenewal only reads job.id and job.data.
			const job = {
				id: "renewal-dedupe-test",
				data: {
					type: "renewal",
					data: {
						subscription_id: subscriptionId,
						period_end: periodEnd.toISOString(),
					},
				},
			} as Job<SubscriptionJobData>;
			return handleSubscriptionRenewal(
				context,
				job,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);
		};

		const stateOf = async (key: string) => {
			const [subscription, invoices] = await Promise.all([
				kit.pool.query<{
					current_period_start: Date;
					current_period_end: Date;
				}>(
					"select current_period_start, current_period_end from subscriptions where id = $1",
					[key],
				),
				kit.pool.query("select 1 from invoices where subscription_id = $1", [
					key,
				]),
			]);
			const renewals = await queues.subscription.getJobs(["delayed", "wait"]);
			return {
				periodStart: subscription.rows[0]?.current_period_start.getTime(),
				periodEnd: subscription.rows[0]?.current_period_end,
				invoices: invoices.rows.length,
				scheduledPeriodEnds: renewals.map((job) => {
					// SAFETY: renewal tests only enqueue renewal jobs on the subscription queue.
					const renewal = job.data as Extract<
						SubscriptionJobData,
						{ type: "renewal" }
					>;
					return renewal.data.period_end;
				}),
			};
		};

		test("renewal whose invoice dedupes on invoices_subscription_period_idx still advances the period", async () => {
			const { subscriptionId, key, periodEnd } =
				await seedActiveWithPeriodInvoice("OPEN");
			const before = await stateOf(key);

			await runRenewal(subscriptionId, periodEnd);

			const after = await stateOf(key);
			expect(after.periodStart).toBe(periodEnd.getTime());
			expect(after.invoices).toBe(before.invoices);
			expect(after.scheduledPeriodEnds).toEqual([
				new Date(
					Math.floor(after.periodEnd!.getTime() / 1000) * 1000,
				).toISOString(),
			]);
		});

		test("a voided invoice for the new period does not stop the renewal invoice", async () => {
			const { subscriptionId, key, periodEnd } =
				await seedActiveWithPeriodInvoice("VOID");
			const before = await stateOf(key);

			await runRenewal(subscriptionId, periodEnd);

			const after = await stateOf(key);
			expect(after.periodStart).toBe(periodEnd.getTime());
			expect(after.invoices).toBe(before.invoices + 1);
		});
	},
);
