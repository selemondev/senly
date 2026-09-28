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

import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	enqueueDueSubscriptionResumes,
	handleSubscriptionRenewal,
	handleSubscriptionResume,
} from "@/core/queue/workers/worker";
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
	"scheduled subscription resume (real PostgreSQL + Redis)",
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
				prefix: `test-resume-${Math.trunc(process.hrtime()[1]).toString(36)}`,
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

		let seq = 0;
		const seedPaused = async (resumesAt: Date | null) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `resume-${Date.now()}-${seq}@example.com`,
				first_name: "Mwangi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Resume plan ${Date.now()}-${seq}`,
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
			await kit.pool.query(
				"update subscriptions set status = 'PAUSED', paused_at = $2, resumes_at = $3 where id = $1",
				[
					stripPrefix(subscription.id),
					new Date(Date.now() - DAY_MS),
					resumesAt,
				],
			);
			return subscription;
		};

		const runResume = (subscriptionId: string) =>
			handleSubscriptionResume(
				context,
				{
					id: "resume-sweep-test",
					data: { type: "resume", data: { subscription_id: subscriptionId } },
				} as Job<SubscriptionJobData>,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

		const stateOf = async (subscriptionId: string) => {
			const key = stripPrefix(subscriptionId);
			const [subscription, events, audits, invoices] = await Promise.all([
				kit.pool.query<{ status: string; resumes_at: Date | null }>(
					"select status, resumes_at from subscriptions where id = $1",
					[key],
				),
				kit.pool.query<{ type: string }>(
					"select type from events where object_id = $1 order by created_at",
					[key],
				),
				kit.pool.query<{ actor_type: string }>(
					"select actor_type from audit_logs where object_type = 'subscription' and object_id in ($1, $2)",
					[key, subscriptionId],
				),
				kit.pool.query("select 1 from invoices where subscription_id = $1", [
					key,
				]),
			]);
			return {
				status: subscription.rows[0]?.status,
				resumesAt: subscription.rows[0]?.resumes_at ?? null,
				eventTypes: events.rows.map((row) => row.type),
				auditActors: audits.rows.map((row) => row.actor_type),
				invoices: invoices.rows.length,
			};
		};

		test("queues a resume only for subscriptions whose resume date has passed", async () => {
			const due = await seedPaused(new Date(Date.now() - 60_000));
			const later = await seedPaused(new Date(Date.now() + DAY_MS));
			const open = await seedPaused(null);

			const result = await enqueueDueSubscriptionResumes(
				kit.internalAdapter,
				queues,
				100,
			);

			const queued = (await queues.subscription.getJobs(["waiting", "delayed"]))
				.filter((job) => job.data.type === "resume")
				.map((job) =>
					job.data.type === "resume"
						? stripPrefix(job.data.data.subscription_id)
						: null,
				);
			expect(result).toEqual({ due: 1, enqueued: 1 });
			expect(queued).toEqual([stripPrefix(due.id)]);
			expect(queued).not.toContain(stripPrefix(later.id));
			expect(queued).not.toContain(stripPrefix(open.id));
		});

		test("resumes a due subscription as the system without prorating", async () => {
			const subscription = await seedPaused(new Date(Date.now() - 60_000));
			const invoicesBefore = (await stateOf(subscription.id)).invoices;

			await runResume(subscription.id);

			expect(await stateOf(subscription.id)).toMatchObject({
				status: SubscriptionStatus.ACTIVE,
				resumesAt: null,
				eventTypes: ["subscription.resumed"],
				auditActors: ["SYSTEM"],
				invoices: invoicesBefore,
			});
		});

		test("a queued resume leaves a subscription whose resume date moved later", async () => {
			const subscription = await seedPaused(new Date(Date.now() + DAY_MS));

			await runResume(subscription.id);

			expect(await stateOf(subscription.id)).toMatchObject({
				status: SubscriptionStatus.PAUSED,
				eventTypes: [],
			});
		});

		test("a resume after the period ended starts and bills a new period from now", async () => {
			const subscription = await seedPaused(new Date(Date.now() - 60_000));
			const key = stripPrefix(subscription.id);
			const oldStart = new Date(Date.now() - 40 * DAY_MS);
			await kit.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
				[key, oldStart, new Date(Date.now() - 10 * DAY_MS)],
			);
			await kit.pool.query(
				"update invoices set period_start = $2 where subscription_id = $1",
				[key, oldStart],
			);
			const before = Date.now();

			await runResume(subscription.id);

			const { rows } = await kit.pool.query<{
				current_period_start: Date;
				current_period_end: Date;
			}>(
				"select current_period_start, current_period_end from subscriptions where id = $1",
				[key],
			);
			const period = rows[0];
			if (!period) throw new Error("the subscription is gone");
			expect(period.current_period_start.getTime()).toBeGreaterThanOrEqual(
				before - 1000,
			);
			const length =
				period.current_period_end.getTime() -
				period.current_period_start.getTime();
			expect(length).toBeGreaterThanOrEqual(28 * DAY_MS);
			expect(length).toBeLessThanOrEqual(31 * DAY_MS);

			const { rows: billed } = await kit.pool.query<{
				id: string;
				total: number;
			}>(
				"select id, total from invoices where subscription_id = $1 and period_start = $2",
				[key, period.current_period_start],
			);
			expect(billed).toHaveLength(1);
			expect(Number(billed[0]?.total)).toBe(25_000);
			const billedId = billed[0]?.id ?? "";
			const { rows: invoiceEvents } = await kit.pool.query<{ type: string }>(
				"select type from events where object_id = $1",
				[billedId],
			);
			expect(invoiceEvents.map((row) => row.type)).toEqual(["invoice.created"]);

			const jobs = await queues.invoice.getJobs(["waiting", "delayed"]);
			expect(
				jobs.some(
					(job) =>
						job.data.type === "finalize" &&
						stripPrefix(job.data.data.invoice_id) === billedId,
				),
			).toBe(true);
			const renewals = (
				await queues.subscription.getJobs(["waiting", "delayed"])
			).filter((job) => job.data.type === "renewal");
			expect(
				renewals.map((job) =>
					job.data.type === "renewal" ? job.data.data.period_end : null,
				),
			).toEqual([
				// Jobs carry the period end in whole seconds, as renewal does.
				new Date(
					Math.floor(period.current_period_end.getTime() / 1000) * 1000,
				).toISOString(),
			]);
			expect(
				(await kit.internalAdapter.findSubscriptionsDueForRenewal(new Date()))
					.length,
			).toBe(0);
		});

		test("a renewal queued for the old period end does nothing after a late resume", async () => {
			const subscription = await seedPaused(new Date(Date.now() - 60_000));
			const key = stripPrefix(subscription.id);
			const oldStart = new Date(Date.now() - 40 * DAY_MS);
			const oldEnd = new Date(
				Math.floor((Date.now() - 10 * DAY_MS) / 1000) * 1000 + 123,
			);
			await kit.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
				[key, oldStart, oldEnd],
			);
			await kit.pool.query(
				"update invoices set period_start = $2 where subscription_id = $1",
				[key, oldStart],
			);
			await runResume(subscription.id);
			const periodOf = async () =>
				(
					await kit.pool.query<{ current_period_end: Date }>(
						"select current_period_end from subscriptions where id = $1",
						[key],
					)
				).rows[0]?.current_period_end.getTime();
			const resumedEnd = await periodOf();
			const invoicesAfterResume = (await stateOf(subscription.id)).invoices;

			await handleSubscriptionRenewal(
				context,
				{
					id: "stale-renewal-test",
					data: {
						type: "renewal",
						data: {
							subscription_id: subscription.id,
							period_end: new Date(
								Math.floor(oldEnd.getTime() / 1000) * 1000,
							).toISOString(),
						},
					},
				} as Job<SubscriptionJobData>,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

			expect(await periodOf()).toBe(resumedEnd);
			expect((await stateOf(subscription.id)).invoices).toBe(
				invoicesAfterResume,
			);
		});

		test("restarting a paused trial bills no usage from the trial", async () => {
			const subscription = await seedPaused(new Date(Date.now() - 60_000));
			await kit.pool.query(
				"update subscriptions set trial_start = $2, current_period_start = $2, trial_end = $3, current_period_end = $3 where id = $1",
				[
					stripPrefix(subscription.id),
					new Date(Date.now() - 20 * DAY_MS),
					new Date(Date.now() - 5 * DAY_MS),
				],
			);

			const resumed = await kit.internalAdapter.resumeSubscription(
				subscription.id,
			);

			expect(resumed?.period_restarted).toBe(true);
			expect(resumed?.unbilled_usage_period).toBeNull();
		});
	},
);
