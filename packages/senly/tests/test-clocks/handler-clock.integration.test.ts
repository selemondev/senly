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

import { addPrefix, stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handleInvoiceFinalize,
	handleSubscriptionRenewal,
} from "@/core/queue/workers/worker";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	InvoiceJobData,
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

const PERIOD_START = new Date("2030-02-01T00:00:00Z");
const FROZEN_AT = new Date("2030-03-01T00:00:00Z");
const NEXT_PERIOD_END = new Date("2030-04-01T00:00:00Z");

describe.skipIf(skip !== null)(
	"worker handlers on a test clock (real PostgreSQL + Redis)",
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
				prefix: `test-handler-clock-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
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
			await queues.subscription.obliterate({ force: true });
		});

		const seedClockedSubscriptionDueAtFrozenTime = async () => {
			const clock = await kit.internalAdapter.createTestClock({
				name: "renewal",
				frozen_time: FROZEN_AT,
			});
			const customer = await kit.internalAdapter.createCustomer({
				email: "clocked-renewal@example.com",
				first_name: "Wanjiru",
				phone_number: "254708000001",
				test_clock_id: clock.id,
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: "Clocked plan",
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
			await kit.pool.query(
				`update subscriptions set status = 'ACTIVE', test_clock_id = $2,
				 current_period_start = $3, current_period_end = $4, billing_cycle_anchor = $3
				 where id = $1`,
				[key, stripPrefix(clock.id), PERIOD_START, FROZEN_AT],
			);
			await queues.subscription.obliterate({ force: true });
			return { subscriptionId: subscription.id, key };
		};

		test("a renewal runs at the clock's frozen time, not wall time", async () => {
			const { subscriptionId, key } =
				await seedClockedSubscriptionDueAtFrozenTime();

			await handleSubscriptionRenewal(
				context,
				// SAFETY: the handler reads only `id` and `data` from the job.
				{
					id: "handler-clock-renewal",
					data: {
						type: "renewal",
						data: {
							subscription_id: subscriptionId,
							period_end: FROZEN_AT.toISOString(),
						},
					},
				} as Job<SubscriptionJobData>,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

			const subscription = await kit.pool.query<{
				current_period_start: Date;
				current_period_end: Date;
			}>(
				"select current_period_start, current_period_end from subscriptions where id = $1",
				[key],
			);
			expect(subscription.rows[0]?.current_period_start.toISOString()).toBe(
				FROZEN_AT.toISOString(),
			);
			expect(subscription.rows[0]?.current_period_end.toISOString()).toBe(
				NEXT_PERIOD_END.toISOString(),
			);

			const renewal = await kit.pool.query<{
				id: string;
				period_end: Date;
			}>(
				"select id, period_end from invoices where subscription_id = $1 and period_start = $2",
				[key, FROZEN_AT],
			);
			expect(renewal.rows).toHaveLength(1);
			expect(renewal.rows[0]!.period_end.toISOString()).toBe(
				NEXT_PERIOD_END.toISOString(),
			);

			const scheduled = await queues.subscription.getJobs(["delayed"]);
			expect(scheduled).toHaveLength(1);
			expect(scheduled[0]!.opts.delay).toBe(
				NEXT_PERIOD_END.getTime() - FROZEN_AT.getTime(),
			);

			const renewalInvoiceId = renewal.rows[0]!.id;
			await handleInvoiceFinalize(
				context,
				// SAFETY: the handler reads only `id` and `data` from the job.
				{
					id: "handler-clock-finalize",
					data: {
						type: "finalize",
						data: { invoice_id: addPrefix("invoices", renewalInvoiceId) },
					},
				} as Job<InvoiceJobData>,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

			const finalized = await kit.pool.query<{
				finalized_at: Date;
				due_date: Date;
			}>("select finalized_at, due_date from invoices where id = $1", [
				renewalInvoiceId,
			]);
			expect(finalized.rows[0]!.finalized_at.toISOString()).toBe(
				FROZEN_AT.toISOString(),
			);
			expect(finalized.rows[0]!.due_date.toISOString()).toBe(
				new Date(FROZEN_AT.getTime() + 7 * DAY_MS).toISOString(),
			);
		});
	},
);
