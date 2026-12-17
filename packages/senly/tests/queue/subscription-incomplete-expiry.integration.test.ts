import { randomUUID } from "node:crypto";

import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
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
	enqueueDueIncompleteExpiries,
	handleSubscriptionIncompleteExpiry,
} from "@/core/queue/workers/subscriptions";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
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
const HOUR_MS = 60 * 60 * 1000;

describe.skipIf(skip !== null)(
	"incomplete subscription expiry (real PostgreSQL + Redis)",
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
				prefix: `test-incomplete-${Math.trunc(process.hrtime()[1]).toString(36)}`,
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

		beforeEach(async () => {
			await kit.reset();
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		let seq = 0;
		const seedIncomplete = async (startedHoursAgo: number) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `incomplete-${seq}@example.com`,
				first_name: "Njeri",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Incomplete plan ${seq}`,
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
			const {
				rows: [first],
			} = await kit.pool.query<{ id: string }>(
				"select id from invoices where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);
			await kit.internalAdapter.finalizeInvoice(first!.id);
			const start = new Date(Date.now() - startedHoursAgo * HOUR_MS);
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

		const runExpiry = (subscriptionId: string) =>
			handleSubscriptionIncompleteExpiry(
				context,
				partialFake<Job<SubscriptionJobData>>({
					id: `expire-${subscriptionId}`,
					data: {
						type: "incomplete_expiry",
						data: { subscription_id: subscriptionId },
					},
				}),
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);

		const stateOf = async (subscriptionId: string) => {
			const key = stripPrefix(subscriptionId);
			const {
				rows: [subscription],
			} = await kit.pool.query<{ status: string; ended_at: Date | null }>(
				"select status, ended_at from subscriptions where id = $1",
				[key],
			);
			const { rows: invoices } = await kit.pool.query<{ status: string }>(
				"select status from invoices where subscription_id = $1",
				[key],
			);
			const { rows: intents } = await kit.pool.query<{ status: string }>(
				"select status from payment_intents where subscription_id = $1",
				[key],
			);
			const { rows: events } = await kit.pool.query<{
				data: { previous_attributes?: { status?: string } };
			}>(
				"select data from events where type = 'subscription.updated' and object_id = $1",
				[key],
			);
			return {
				status: subscription!.status,
				ended: subscription!.ended_at !== null,
				invoices: invoices.map((invoice) => invoice.status),
				intents: intents.map((intent) => intent.status),
				updates: events.map(
					(event) => event.data.previous_attributes?.status ?? null,
				),
			};
		};

		test("the sweep expires a subscription still incomplete after 23 hours and voids its first invoice and payment", async () => {
			const stale = await seedIncomplete(24);
			const fresh = await seedIncomplete(22);

			expect(
				await enqueueDueIncompleteExpiries(kit.internalAdapter, queues, 100),
			).toEqual({ due: 1, enqueued: 1 });
			await enqueueDueIncompleteExpiries(kit.internalAdapter, queues, 100);
			const queued = await queues.subscription.getJobs(["waiting", "delayed"]);
			expect(
				queued
					.filter((job) => job.data.type === "incomplete_expiry")
					.map((job) =>
						job.data.type === "incomplete_expiry"
							? job.data.data.subscription_id
							: null,
					),
			).toEqual([stale.id]);

			await Promise.all([runExpiry(stale.id), runExpiry(stale.id)]);
			await runExpiry(fresh.id);

			expect(await stateOf(stale.id)).toEqual({
				status: SubscriptionStatus.INCOMPLETE_EXPIRED,
				ended: true,
				invoices: [InvoiceStatus.VOID],
				intents: [PaymentIntentStatus.CANCELED],
				updates: [SubscriptionStatus.INCOMPLETE],
			});
			expect(await stateOf(fresh.id)).toEqual({
				status: SubscriptionStatus.INCOMPLETE,
				ended: false,
				invoices: [InvoiceStatus.OPEN],
				intents: [PaymentIntentStatus.REQUIRES_CONFIRMATION],
				updates: [],
			});
		});

		test("a payment in flight defers the expiry until it settles", async () => {
			const subscription = await seedIncomplete(24);
			await kit.pool.query(
				"update payment_intents set status = 'PROCESSING' where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);

			expect(await runExpiry(subscription.id)).toBe("deferred");
			expect(await stateOf(subscription.id)).toMatchObject({
				status: SubscriptionStatus.INCOMPLETE,
				invoices: [InvoiceStatus.OPEN],
				updates: [],
			});

			await kit.pool.query(
				"update payment_intents set status = 'FAILED' where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(await runExpiry(subscription.id)).toBe("expired");
			expect(await stateOf(subscription.id)).toMatchObject({
				status: SubscriptionStatus.INCOMPLETE_EXPIRED,
				invoices: [InvoiceStatus.VOID],
				intents: [PaymentIntentStatus.CANCELED],
			});
		});

		test("subscriptions waiting on a payment in flight do not hold back newer due expiries", async () => {
			const waiting = [];
			for (const hoursAgo of [30, 29, 28]) {
				const subscription = await seedIncomplete(hoursAgo);
				await kit.pool.query(
					"update payment_intents set status = 'PROCESSING' where subscription_id = $1",
					[stripPrefix(subscription.id)],
				);
				waiting.push(subscription);
			}
			const due = await seedIncomplete(24);

			expect(
				await enqueueDueIncompleteExpiries(kit.internalAdapter, queues, 2),
			).toEqual({ due: 1, enqueued: 1 });
			const queued = await queues.subscription.getJobs(["waiting", "delayed"]);
			expect(
				queued.map((job) =>
					job.data.type === "incomplete_expiry"
						? job.data.data.subscription_id
						: null,
				),
			).toEqual([due.id]);

			await kit.pool.query(
				"update payment_intents set status = 'FAILED' where subscription_id = $1",
				[stripPrefix(waiting[0]!.id)],
			);
			expect(
				await enqueueDueIncompleteExpiries(kit.internalAdapter, queues, 2),
			).toEqual({ due: 2, enqueued: 2 });
		});

		test("a subscription paid before the sweep runs stays active", async () => {
			const subscription = await seedIncomplete(24);
			await kit.pool.query(
				"update subscriptions set status = 'ACTIVE' where id = $1",
				[stripPrefix(subscription.id)],
			);

			expect(
				await enqueueDueIncompleteExpiries(kit.internalAdapter, queues, 100),
			).toEqual({ due: 0, enqueued: 0 });
			expect(await runExpiry(subscription.id)).toBe("skipped");
			expect((await stateOf(subscription.id)).status).toBe(
				SubscriptionStatus.ACTIVE,
			);
		});
	},
);
