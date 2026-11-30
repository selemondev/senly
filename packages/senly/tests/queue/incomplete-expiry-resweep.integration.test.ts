import { randomUUID } from "node:crypto";

import {
	CollectionMethod,
	Currency,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import type { Queue } from "bullmq";
import { Worker } from "bullmq";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { enqueueDueIncompleteExpiries } from "@/core/queue/workers/subscriptions";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const HOUR_MS = 60 * 60 * 1000;

describe.skipIf(integrationUnavailableReason() !== null)(
	"incomplete-expiry job that fails (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let worker: Worker | undefined;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-expiry-resweep-${Math.trunc(process.hrtime()[1]).toString(36)}`,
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

		afterEach(async () => {
			await worker?.close();
			worker = undefined;
		});

		const seedStaleIncomplete = async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `expiry-resweep-${seq}@example.com`,
				first_name: "Njeri",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 40_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const methodId = randomUUID();
			await kit.pool.query(
				"insert into payment_methods (id, customer_id, payment_provider, payer_type, payer_identifier, is_default, updated_at) values ($1, $2, 'DARAJA', 'phone', $3, true, now())",
				[methodId, stripPrefix(customer.id), customer.phone_number],
			);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: stripPrefix(customer.id),
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				payment_method_id: methodId,
				cancel_at_period_end: false,
			});
			expect(subscription.status).toBe(SubscriptionStatus.INCOMPLETE);
			const start = new Date(Date.now() - 24 * HOUR_MS);
			await kit.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3, billing_cycle_anchor = $2 where id = $1",
				[
					stripPrefix(subscription.id),
					start,
					new Date(start.getTime() + 30 * 24 * HOUR_MS),
				],
			);
			return subscription;
		};

		const expiryJobs = async (queue: Queue) =>
			(
				await queue.getJobs([
					"waiting",
					"delayed",
					"active",
					"failed",
					"prioritized",
				])
			).filter((job) => job.name === "subscription:incomplete_expiry");

		const failEveryAttempt = () => {
			worker = new Worker(
				queues.subscription.name,
				async (): Promise<unknown> => {
					throw new Error("handler failed");
				},
				{ connection: redis.connection },
			);
		};

		const promoteDelayedUntilFailed = async (jobId: string) => {
			await vi.waitFor(
				async () => {
					const job = await queues.subscription.getJob(jobId);
					if ((await job?.getState()) === "delayed") await job?.promote();
					expect(await job?.getState()).toBe("failed");
				},
				{ timeout: 30_000, interval: 100 },
			);
		};

		it("is queued again by the next sweep after it failed all 3 attempts", async () => {
			const stale = await seedStaleIncomplete();
			failEveryAttempt();
			await enqueueDueIncompleteExpiries(kit.internalAdapter, queues, 100);
			const [first] = await expiryJobs(queues.subscription);
			await promoteDelayedUntilFailed(first!.id!);
			expect((await queues.subscription.getJob(first!.id!))?.attemptsMade).toBe(
				3,
			);
			await worker?.close();
			worker = undefined;

			await enqueueDueIncompleteExpiries(kit.internalAdapter, queues, 100);

			const waiting = (await expiryJobs(queues.subscription)).filter(
				(job) => job.id !== first!.id,
			);
			expect(waiting).toHaveLength(1);
			expect(waiting[0]?.data).toEqual({
				type: "incomplete_expiry",
				data: { subscription_id: stale.id },
			});
		}, 60_000);

		it("is not queued a second time by a sweep while its retry is waiting", async () => {
			await seedStaleIncomplete();
			failEveryAttempt();
			await enqueueDueIncompleteExpiries(kit.internalAdapter, queues, 100);
			const [job] = await expiryJobs(queues.subscription);
			await vi.waitFor(
				async () =>
					expect(await queues.subscription.getJobState(job!.id!)).toBe(
						"delayed",
					),
				{ timeout: 15_000, interval: 100 },
			);

			await enqueueDueIncompleteExpiries(kit.internalAdapter, queues, 100);
			await enqueueDueIncompleteExpiries(kit.internalAdapter, queues, 100);

			expect(
				(await expiryJobs(queues.subscription)).map((entry) => entry.id),
			).toEqual([job!.id]);
		}, 60_000);

		it("is not queued a second time by a sweep while it waits unprocessed", async () => {
			await seedStaleIncomplete();
			await enqueueDueIncompleteExpiries(kit.internalAdapter, queues, 100);
			await enqueueDueIncompleteExpiries(kit.internalAdapter, queues, 100);

			expect(await expiryJobs(queues.subscription)).toHaveLength(1);
		}, 60_000);
	},
);
