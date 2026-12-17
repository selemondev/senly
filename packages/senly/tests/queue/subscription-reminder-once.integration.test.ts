import {
	CollectionMethod,
	Currency,
	Discount,
	DiscountDuration,
	Model,
	Price,
	Product,
	UsageAggregation,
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

import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleSubscriptionReminder } from "@/core/queue/workers/subscription-reminders";
import {
	discountCreateRequestSchema,
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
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

type ReminderKind = "trial" | "renewal";

describe.skipIf(skip !== null)(
	"subscription reminder worker (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let emailQueue: NonNullable<InternalQueues["email"]>;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-reminder-${Math.trunc(process.hrtime()[1]).toString(36)}`,
				email: true,
			});
			if (!queues.email)
				throw new Error("createQueues returned no email queue");
			emailQueue = queues.email;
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
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
			await queues.subscription.obliterate({ force: true });
			await emailQueue.obliterate({ force: true });
		}, 60_000);

		let seq = 0;
		const seedSubscription = async (options: { kind: ReminderKind }) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `reminder-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: "+254712345678",
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Reminder plan ${Date.now()}-${seq}`,
					type: Product.SERVICE,
					tax: 16,
				}),
			);
			const flat = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 10_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const meter = await kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `Calls ${seq}`,
					slug: `calls_${Date.now()}_${seq}`,
					event_name: `calls.${Date.now()}.${seq}`,
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
					active: true,
				}),
			);
			const metered = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					meter_id: meter.id,
					unit_amount: 5000,
					currency: Currency.KES,
					type: Price.METERED,
					pricing_model: Model.PER_UNIT,
					usage_aggregation: UsageAggregation.SUM,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const discount = await kit.internalAdapter.createDiscount(
				discountCreateRequestSchema.parse({
					code: `REM${Date.now().toString(36)}${seq}`,
					type: Discount.PERCENTAGE,
					percent_off: 10,
					minimum_amount: 0,
					maximum_discount_amount: 0,
					duration: DiscountDuration.FOREVER,
					applies_to_all_products: true,
					applies_to_all_prices: true,
				}),
			);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [
					{ price_id: flat.id, quantity: 1 },
					{ price_id: metered.id, quantity: 1 },
				],
				collection_method:
					options.kind === "trial"
						? CollectionMethod.SEND_INVOICE
						: CollectionMethod.SEND_INVOICE,
				days_until_due: options.kind === "trial" ? undefined : 7,
				cancel_at_period_end: false,
				discount_id: discount.id,
				trial_period_days: options.kind === "trial" ? 4 : undefined,
			});
			const key = stripPrefix(subscription.id);
			const periodEnd = new Date(
				Math.floor((Date.now() + 2 * DAY_MS) / 1000) * 1000,
			);
			if (options.kind === "trial") {
				await kit.pool.query(
					"update subscriptions set trial_end = $2, current_period_end = $2 where id = $1",
					[key, periodEnd],
				);
			} else {
				await kit.pool.query(
					"update subscriptions set status = 'ACTIVE', collection_method = 'SEND_INVOICE', days_until_due = null, trial_end = null, current_period_start = $2, current_period_end = $3 where id = $1",
					[key, new Date(periodEnd.getTime() - 30 * DAY_MS), periodEnd],
				);
			}
			await queues.subscription.obliterate({ force: true });
			await emailQueue.obliterate({ force: true });
			return { customer, subscription, key, periodEnd };
		};

		// SAFETY: the handler reads only id and data from the job.
		const runReminder = (
			subscriptionId: string,
			kind: ReminderKind,
			periodEnd: Date,
			jobId: string,
		) =>
			handleSubscriptionReminder(
				context,
				{
					id: jobId,
					data: {
						type: "reminder",
						data: {
							subscription_id: subscriptionId,
							kind,
							period_end: periodEnd.toISOString(),
						},
					},
				} as Job<SubscriptionJobData>,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

		const reminderEvents = async (
			key: string,
			type: "subscription.trial_will_end" | "invoice.upcoming",
		) => {
			const { rows } = await kit.pool.query<{
				data: { amount_due?: number; currency?: string };
			}>("select data from events where object_id = $1 and type = $2", [
				key,
				type,
			]);
			return rows;
		};

		const emailTypes = async () => {
			const jobs = await emailQueue.getJobs([
				"waiting",
				"delayed",
				"active",
				"prioritized",
			]);
			// SAFETY: only email jobs are enqueued on this queue.
			return jobs.map((job) => (job.data as { type: string }).type);
		};

		test("two reminder jobs for one period end send one invoice.upcoming event and one email", async () => {
			const { subscription, key, periodEnd } = await seedSubscription({
				kind: "renewal",
			});

			await runReminder(subscription.id, "renewal", periodEnd, "reminder-a");
			await runReminder(subscription.id, "renewal", periodEnd, "reminder-b");

			expect(await reminderEvents(key, "invoice.upcoming")).toHaveLength(1);
			expect(await emailTypes()).toEqual(["invoice.upcoming"]);
		});

		test("two reminder jobs running together send one invoice.upcoming event and one email", async () => {
			const { subscription, key, periodEnd } = await seedSubscription({
				kind: "renewal",
			});

			const results = await Promise.allSettled([
				runReminder(subscription.id, "renewal", periodEnd, "reminder-a"),
				runReminder(subscription.id, "renewal", periodEnd, "reminder-b"),
			]);

			expect(
				results.filter((result) => result.status === "rejected"),
			).toHaveLength(0);
			expect(await reminderEvents(key, "invoice.upcoming")).toHaveLength(1);
			expect(await emailTypes()).toEqual(["invoice.upcoming"]);
		});

		test("two reminder jobs for one trial end send one subscription.trial_will_end event and one email", async () => {
			const { subscription, key, periodEnd } = await seedSubscription({
				kind: "trial",
			});

			await runReminder(subscription.id, "trial", periodEnd, "reminder-a");
			await runReminder(subscription.id, "trial", periodEnd, "reminder-b");

			expect(
				await reminderEvents(key, "subscription.trial_will_end"),
			).toHaveLength(1);
			expect(await emailTypes()).toEqual(["subscription.trial_ending"]);
			const [email] = await emailQueue.getJobs([
				"waiting",
				"delayed",
				"prioritized",
			]);
			expect(email?.data).toMatchObject({
				data: { charges_automatically: false, currency: "KES" },
			});
		});

		test("invoice.upcoming carries the amount due after discount and tax without metered usage", async () => {
			const { subscription, key, periodEnd } = await seedSubscription({
				kind: "renewal",
			});

			await runReminder(subscription.id, "renewal", periodEnd, "reminder-a");

			const [event] = await reminderEvents(key, "invoice.upcoming");
			expect(event?.data).toMatchObject({
				amount_due: 10_440,
				currency: Currency.KES,
			});
		});

		test("a customer with no email address gets the event and no email", async () => {
			const { customer, subscription, key, periodEnd } = await seedSubscription(
				{ kind: "renewal" },
			);
			await kit.pool.query("update customers set email = '' where id = $1", [
				stripPrefix(customer.id),
			]);

			await runReminder(subscription.id, "renewal", periodEnd, "reminder-a");

			expect(await reminderEvents(key, "invoice.upcoming")).toHaveLength(1);
			expect(await emailTypes()).toEqual([]);
		});

		test("a trial that ended early gets no reminder", async () => {
			const { subscription, key, periodEnd } = await seedSubscription({
				kind: "trial",
			});
			await kit.pool.query(
				"update subscriptions set status = 'ACTIVE', trial_start = null, trial_end = null where id = $1",
				[key],
			);

			await runReminder(subscription.id, "trial", periodEnd, "reminder-a");

			expect(
				await reminderEvents(key, "subscription.trial_will_end"),
			).toHaveLength(0);
			expect(await emailTypes()).toEqual([]);
		});

		test("a subscription set to cancel at period end gets no renewal reminder", async () => {
			const { subscription, key, periodEnd } = await seedSubscription({
				kind: "renewal",
			});
			await kit.pool.query(
				"update subscriptions set cancel_at_period_end = true where id = $1",
				[key],
			);

			await runReminder(subscription.id, "renewal", periodEnd, "reminder-a");

			expect(await reminderEvents(key, "invoice.upcoming")).toHaveLength(0);
			expect(await emailTypes()).toEqual([]);
		});
	},
);
