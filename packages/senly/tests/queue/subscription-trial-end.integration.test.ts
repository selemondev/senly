import {
	BenefitGrantStatus,
	BenefitType,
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
import { handleSubscriptionTrialEnd } from "@/core/queue/workers/subscriptions";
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
	"subscription trial end (real PostgreSQL + Redis)",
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
				prefix: `test-trial-end-${Math.trunc(process.hrtime()[1]).toString(36)}`,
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
		});

		const seedEndedTrial = async (cancelAtPeriodEnd: boolean) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `trial-${Date.now()}@example.com`,
				first_name: "Njeri",
				phone_number: "+254700000001",
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Trial plan ${Date.now()}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 50_000,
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
				trial_period_days: 14,
			});
			expect(subscription.status).toBe(SubscriptionStatus.TRIALING);

			const trialStart = new Date(Date.now() - 14 * DAY_MS);
			const trialEnd = new Date(Date.now() - 60_000);
			await kit.pool.query(
				`update subscriptions
				 set trial_start = $2, trial_end = $3, current_period_start = $2,
				     current_period_end = $3, cancel_at_period_end = $4,
				     canceled_at = $5
				 where id = $1`,
				[
					stripPrefix(subscription.id),
					trialStart,
					trialEnd,
					cancelAtPeriodEnd,
					cancelAtPeriodEnd ? new Date(Date.now() - 3 * DAY_MS) : null,
				],
			);

			const benefit = await kit.internalAdapter.createBenefit({
				type: BenefitType.CUSTOM,
				name: `Trial benefit ${Date.now()}`,
				slug: `trial-benefit-${Date.now()}`,
				properties: {},
			});
			const grant = await kit.internalAdapter.createBenefitGrant({
				benefit_id: benefit.id,
				customer_id: customer.id,
				subscription_id: subscription.id,
				properties: {},
			});
			await kit.internalAdapter.updateBenefitGrantStatusIfCurrent(
				grant.id,
				[BenefitGrantStatus.PENDING],
				{ status: BenefitGrantStatus.GRANTED, granted_at: new Date() },
			);

			return { subscription, grantId: grant.id };
		};

		const runTrialEnd = (subscriptionId: string) =>
			handleSubscriptionTrialEnd(
				context,
				partialFake<Job<SubscriptionJobData>>({
					id: "trial-end-test",
					data: {
						type: "trial_end",
						data: { subscription_id: subscriptionId },
					},
				}),
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

		const stateOf = async (subscriptionId: string, grantId: string) => {
			const key = stripPrefix(subscriptionId);
			const [subscription, invoices, events, grant] = await Promise.all([
				kit.pool.query<{ status: string; ended_at: Date | null }>(
					"select status, ended_at from subscriptions where id = $1",
					[key],
				),
				kit.pool.query("select id from invoices where subscription_id = $1", [
					key,
				]),
				kit.pool.query<{ type: string }>(
					"select type from events where object_id = $1 order by created_at",
					[key],
				),
				kit.pool.query<{ status: string }>(
					"select status from benefit_grants where id = $1",
					[stripPrefix(grantId)],
				),
			]);
			return {
				status: subscription.rows[0]?.status,
				endedAt: subscription.rows[0]?.ended_at ?? null,
				invoices: invoices.rows.length,
				eventTypes: events.rows.map((row) => row.type),
				grant: grant.rows[0]?.status,
			};
		};

		test("ends a trial marked to cancel instead of billing a period", async () => {
			const { subscription, grantId } = await seedEndedTrial(true);

			await runTrialEnd(subscription.id);

			const state = await stateOf(subscription.id, grantId);
			expect(state).toMatchObject({
				status: SubscriptionStatus.CANCELED,
				invoices: 0,
				eventTypes: ["subscription.canceled"],
				grant: BenefitGrantStatus.REVOKED,
			});
			expect(state.endedAt).toBeInstanceOf(Date);
		});

		test("activates and invoices a trial that is not marked to cancel", async () => {
			const { subscription, grantId } = await seedEndedTrial(false);

			await runTrialEnd(subscription.id);

			const state = await stateOf(subscription.id, grantId);
			expect(state).toMatchObject({
				status: SubscriptionStatus.ACTIVE,
				endedAt: null,
				invoices: 1,
				grant: BenefitGrantStatus.GRANTED,
			});
			expect(state.eventTypes).not.toContain("subscription.canceled");
		});
	},
);
