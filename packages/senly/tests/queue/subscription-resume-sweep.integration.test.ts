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
	},
);
