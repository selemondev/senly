import { CollectionMethod, Currency, Price, Product } from "@senly/shared";
import type { Job } from "bullmq";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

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
	"renewal job delivered twice at once (real PostgreSQL + Redis)",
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
				prefix: `test-renewal-concurrent-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			// SAFETY: the renewal handler reads only these context fields.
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

		test("two renewal jobs for one period running together create one invoice and advance the period once", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `renewal-concurrent-${Date.now()}@example.com`,
				first_name: "Achieng",
				phone_number: "+254712345678",
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Renewal concurrent plan ${Date.now()}`,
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
			await queues.subscription.obliterate({ force: true });
			await queues.invoice.obliterate({ force: true });
			const before = await kit.pool.query(
				"select 1 from invoices where subscription_id = $1",
				[key],
			);

			// SAFETY: the renewal handler reads only id and data from the job.
			const renew = (id: string) =>
				handleSubscriptionRenewal(
					context,
					{
						id,
						data: {
							type: "renewal",
							data: {
								subscription_id: subscription.id,
								period_end: periodEnd.toISOString(),
							},
						},
					} as Job<SubscriptionJobData>,
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);
			const results = await Promise.allSettled([
				renew("renewal-a"),
				renew("renewal-b"),
			]);

			const after = await kit.pool.query(
				"select 1 from invoices where subscription_id = $1",
				[key],
			);
			const period = await kit.pool.query<{ current_period_start: Date }>(
				"select current_period_start from subscriptions where id = $1",
				[key],
			);
			expect({
				rejected: results.filter((result) => result.status === "rejected")
					.length,
				newInvoices: after.rows.length - before.rows.length,
				periodStart: period.rows[0]?.current_period_start.getTime(),
			}).toEqual({
				rejected: 0,
				newInvoices: 1,
				periodStart: periodEnd.getTime(),
			});
		});
	},
);
