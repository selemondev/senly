import {
	CollectionMethod,
	Currency,
	Price,
	Product,
	SubscriptionScheduleStatus,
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
import { handleSubscriptionRenewal } from "@/core/queue/workers/subscriptions";
import { createRuntimeEvents } from "@/core/runtime/events";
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
	"subscription schedule phases at renewal (real PostgreSQL + Redis)",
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
				prefix: `test-schedule-renewal-${Math.trunc(process.hrtime()[1]).toString(36)}`,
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
				runtimeEvents: createRuntimeEvents(),
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
					set: () => {},
					logWarning: () => {},
					flush: async () => {},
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
			await queues.invoice.obliterate({ force: true });
		}, 60_000);

		let seq = 0;
		const seedPrice = async (productId: string, unitAmount: number) =>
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

		const seedSubscription = async (startQuantity: number) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `schedule-renewal-${Date.now()}-${seq}@example.com`,
				first_name: "Achieng",
				phone_number: "+254712345678",
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Schedule renewal plan ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			const [base, team, scale] = await Promise.all([
				seedPrice(product.id, 10_000),
				seedPrice(product.id, 20_000),
				seedPrice(product.id, 30_000),
			]);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: base.id, quantity: startQuantity }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			const key = stripPrefix(subscription.id);
			const periodStart = new Date(
				Math.floor((Date.now() - 130 * DAY_MS) / 1000) * 1000,
			);
			const periodEnd = new Date(
				Math.floor((Date.now() - 100 * DAY_MS) / 1000) * 1000,
			);
			await kit.pool.query(
				"update subscriptions set status = 'ACTIVE', billing_cycle_anchor = $2, current_period_start = $2, current_period_end = $3 where id = $1",
				[key, periodStart, periodEnd],
			);
			await kit.pool.query(
				"update invoices set period_start = $2, period_end = $3 where subscription_id = $1",
				[key, periodStart, periodEnd],
			);
			await queues.subscription.obliterate({ force: true });
			await queues.invoice.obliterate({ force: true });
			return { customer, subscription, key, base, team, scale };
		};

		const periodEndOf = async (key: string) => {
			const { rows } = await kit.pool.query<{ current_period_end: Date }>(
				"select current_period_end from subscriptions where id = $1",
				[key],
			);
			return rows[0]!.current_period_end;
		};

		// SAFETY: the handler reads only id and data from the job.
		const runRenewal = (
			subscriptionId: string,
			periodEnd: Date,
			jobId = "schedule-renewal-test",
		) =>
			handleSubscriptionRenewal(
				context,
				{
					id: jobId,
					data: {
						type: "renewal",
						data: {
							subscription_id: subscriptionId,
							period_end: periodEnd.toISOString(),
						},
					},
				} as Job<SubscriptionJobData>,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

		const renewOnce = async (subscriptionId: string, key: string) =>
			runRenewal(subscriptionId, await periodEndOf(key));

		const scheduleOf = async (key: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				applied_phases: number;
				last_error: { code: string } | null;
				next_phase_at: Date | null;
			}>(
				"select status, applied_phases, last_error, next_phase_at from subscription_schedules where subscription_id = $1",
				[key],
			);
			return rows[0]!;
		};

		const itemsOf = async (key: string) => {
			const { rows } = await kit.pool.query<{
				price_id: string;
				quantity: number;
			}>(
				"select price_id, quantity from subscription_items where subscription_id = $1 and ended_at is null order by created_at",
				[key],
			);
			return rows;
		};

		const itemId = async (key: string) => {
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from subscription_items where subscription_id = $1 and ended_at is null",
				[key],
			);
			return rows[0]!.id;
		};

		const invoiceLinePrices = async (key: string) => {
			const { rows } = await kit.pool.query<{ price_id: string }>(
				`select l.price_id
				   from invoice_line_items l
				   join invoices i on i.id = l.invoice_id
				  where i.subscription_id = $1
				  order by i.created_at, i.id, l.id`,
				[key],
			);
			return rows.map((row) => row.price_id);
		};

		const invoiceCount = async (key: string) => {
			const { rows } = await kit.pool.query<{ count: string }>(
				"select count(*) from invoices where subscription_id = $1",
				[key],
			);
			return Number(rows[0]!.count);
		};

		test("two phases bill the first price for two renewals, the second on the third, then complete", async () => {
			const { customer, subscription, key, base, team, scale } =
				await seedSubscription(1);
			await kit.internalAdapter.createSubscriptionSchedule({
				subscription_id: subscription.id,
				customer_id: customer.id,
				phases: [
					{ iterations: 2, items: [{ price_id: team.id, quantity: 1 }] },
					{ iterations: null, items: [{ price_id: scale.id, quantity: 1 }] },
				],
			});

			await renewOnce(subscription.id, key);
			expect(await scheduleOf(key)).toMatchObject({
				status: SubscriptionScheduleStatus.PENDING,
				applied_phases: 1,
			});
			expect((await itemsOf(key)).map((item) => item.price_id)).toEqual([
				stripPrefix(team.id),
			]);

			await renewOnce(subscription.id, key);
			expect(await scheduleOf(key)).toMatchObject({
				status: SubscriptionScheduleStatus.PENDING,
				applied_phases: 1,
			});
			expect((await itemsOf(key)).map((item) => item.price_id)).toEqual([
				stripPrefix(team.id),
			]);

			await renewOnce(subscription.id, key);
			expect(await scheduleOf(key)).toMatchObject({
				status: SubscriptionScheduleStatus.COMPLETED,
				applied_phases: 2,
				next_phase_at: null,
			});
			expect((await itemsOf(key)).map((item) => item.price_id)).toEqual([
				stripPrefix(scale.id),
			]);

			expect(await invoiceLinePrices(key)).toEqual([
				stripPrefix(base.id),
				stripPrefix(team.id),
				stripPrefix(team.id),
				stripPrefix(scale.id),
			]);
		});

		test("a phase quantity below the assigned seats fails the schedule and keeps the items", async () => {
			const { customer, subscription, key, base, team } =
				await seedSubscription(3);
			const subscriptionItemId = await itemId(key);
			for (const seat of ["seat-a", "seat-b", "seat-c"]) {
				await kit.internalAdapter.assignSubscriptionSeat({
					subscription_item_id: subscriptionItemId,
					external_seat_id: seat,
				});
			}
			await kit.internalAdapter.createSubscriptionSchedule({
				subscription_id: subscription.id,
				customer_id: customer.id,
				phases: [
					{ iterations: null, items: [{ price_id: team.id, quantity: 2 }] },
				],
			});

			await renewOnce(subscription.id, key);

			const schedule = await scheduleOf(key);
			expect(schedule).toMatchObject({
				status: SubscriptionScheduleStatus.FAILED,
				applied_phases: 0,
				next_phase_at: null,
			});
			expect(schedule.last_error?.code).toBe("SEAT_QUANTITY_BELOW_ASSIGNED");
			expect(await itemsOf(key)).toEqual([
				{ price_id: stripPrefix(base.id), quantity: 3 },
			]);
			expect(await invoiceLinePrices(key)).toEqual([
				stripPrefix(base.id),
				stripPrefix(base.id),
			]);
		});

		test("two renewal jobs for one period apply one phase", async () => {
			const { customer, subscription, key, team, scale } =
				await seedSubscription(1);
			await kit.internalAdapter.createSubscriptionSchedule({
				subscription_id: subscription.id,
				customer_id: customer.id,
				phases: [
					{ iterations: 1, items: [{ price_id: team.id, quantity: 1 }] },
					{ iterations: null, items: [{ price_id: scale.id, quantity: 1 }] },
				],
			});
			const periodEnd = await periodEndOf(key);
			const invoicesBefore = await invoiceCount(key);

			const results = await Promise.allSettled([
				runRenewal(subscription.id, periodEnd, "renewal-a"),
				runRenewal(subscription.id, periodEnd, "renewal-b"),
			]);

			expect(
				results.filter((result) => result.status === "rejected"),
			).toHaveLength(0);
			expect(await scheduleOf(key)).toMatchObject({
				status: SubscriptionScheduleStatus.PENDING,
				applied_phases: 1,
			});
			expect((await itemsOf(key)).map((item) => item.price_id)).toEqual([
				stripPrefix(team.id),
			]);
			expect(await invoiceCount(key)).toBe(invoicesBefore + 1);
		});

		test("replaying a finished renewal job changes no schedule, item or invoice", async () => {
			const { customer, subscription, key, team, scale } =
				await seedSubscription(1);
			await kit.internalAdapter.createSubscriptionSchedule({
				subscription_id: subscription.id,
				customer_id: customer.id,
				phases: [
					{ iterations: 1, items: [{ price_id: team.id, quantity: 1 }] },
					{ iterations: null, items: [{ price_id: scale.id, quantity: 1 }] },
				],
			});
			const periodEnd = await periodEndOf(key);
			await runRenewal(subscription.id, periodEnd, "renewal-first");
			const afterFirst = {
				schedule: await scheduleOf(key),
				items: await itemsOf(key),
				invoices: await invoiceCount(key),
				lines: await invoiceLinePrices(key),
				periodEnd: await periodEndOf(key),
			};

			await runRenewal(subscription.id, periodEnd, "renewal-replay");

			expect({
				schedule: await scheduleOf(key),
				items: await itemsOf(key),
				invoices: await invoiceCount(key),
				lines: await invoiceLinePrices(key),
				periodEnd: await periodEndOf(key),
			}).toEqual(afterFirst);
			expect(afterFirst.schedule.applied_phases).toBe(1);
		});
	},
);
