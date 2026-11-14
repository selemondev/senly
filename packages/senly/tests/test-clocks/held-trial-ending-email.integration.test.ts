import type { SendParams } from "@senly/email";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	CollectionMethod,
	Currency,
	EmailDeliveryStatus,
	PaymentProviders,
	Price,
	Product,
	SubscriptionStatus,
	TestClockStatus,
} from "@senly/shared";
import { Redis } from "ioredis";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import { fixedClock, runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import { createDarajaClient } from "@/core/providers/daraja/client";
import { enqueueTestClockAdvance } from "@/core/queue/queues/jobs";
import { resetRedis } from "@/core/redis";
import {
	paymentMethodCreateRequestSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import { tunnelEventsToken } from "@/core/security";
import {
	runTestClockAdvance,
	type TestClockAdvanceDeps,
} from "@/core/test-clocks";
import { TEST_CLOCK_CUSTOMER_LIMIT } from "@/core/test-clocks/limits";
import type { PaymentContext, TestClockResponse } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION, type ApiVersion } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const unavailable = integrationUnavailableReason() ?? redisUnavailableReason();
const BASE_URL = "http://localhost:3000";
const START = new Date("2030-01-01T00:00:00Z");
const FEB_1 = new Date("2030-02-01T00:00:00Z");
const FEB_3 = new Date("2030-02-03T00:00:00Z");
const MAR_1 = new Date("2030-03-01T00:00:00Z");
const JAN_11 = new Date("2030-01-11T00:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

const ENV_OVERRIDES = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
} satisfies Record<string, string | undefined>;

describe.skipIf(unavailable !== null)(
	"held trial-ending email on a test clock (real PostgreSQL + Redis + workers)",
	() => {
		const savedEnv: Record<string, string | undefined> = {};
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;
		let context: PaymentContext;
		let queues: InternalQueues;
		const sent: Readonly<SendParams>[] = [];

		beforeAll(async () => {
			for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
				savedEnv[key] = process.env[key];
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			database = await createTestDatabase();
			redis = await createTestRedis();
			client = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
				maxRetriesPerRequest: null,
			});
			await client.connect();
			resetRedis();
			senly = createSenly<SenlyOptions>({
				appName: "held-email-test",
				subscriptions: { upcomingRenewalDays: false },
				baseURL: BASE_URL,
				secret:
					"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
				testClocks: true,
				email: {
					provider: "test",
					async send(params) {
						sent.push(params);
						return { provider: "test", accepted: [String(params.to)] };
					},
				},
			});
			context = await senly.$context;
			queues = (await senly.$queues)!;
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			resetRedis();
			client?.disconnect();
			await redis?.teardown();
			await database?.teardown();
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}, 120_000);

		const seedTrial = async () => {
			const internalAdapter = database.internalAdapter;
			const clock = await internalAdapter.createTestClock({
				name: "held-email",
				frozen_time: START,
			});
			const product = await internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: "Held email plan",
					type: Product.SERVICE,
				}),
			);
			const price = await internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 25_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const customer = await internalAdapter.createCustomer({
				email: "trial-holder@example.com",
				first_name: "Wanjiru",
				phone_number: "+254708000077",
				test_clock_id: clock.id,
			});
			const method = await internalAdapter.createPaymentMethod(
				paymentMethodCreateRequestSchema.parse({
					customer_id: customer.id,
					phone_number: "+254708000077",
					provider: PaymentProviders.DARAJA,
				}),
			);
			const subscription = await runWithClock(fixedClock(clock.id, START), () =>
				internalAdapter.createSubscription({
					customer_id: stripPrefix(customer.id),
					payment_method_id: stripPrefix(method.id),
					items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
					collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
					cancel_at_period_end: false,
				}),
			);
			const trialEnd = new Date(START.getTime() + 10 * DAY_MS);
			await database.pool.query(
				`update subscriptions
				    set status = 'TRIALING', current_period_start = $2, current_period_end = $3,
				        billing_cycle_anchor = $2, trial_start = $2, trial_end = $3
				  where id = $1`,
				[stripPrefix(subscription.id), START, trialEnd],
			);
			return { clock, customer, subscription, trialEnd };
		};

		const heldEmails = async (clockId: string) =>
			(
				await context.internalAdapter.listEmailDeliveries(
					10,
					undefined,
					undefined,
					{ test_clock_id: stripPrefix(clockId) },
				)
			).data;

		const advanceTo = async (clockId: string, to: Date) => {
			const advancing = await database.internalAdapter.transitionTestClock(
				clockId,
				[TestClockStatus.READY, TestClockStatus.FAILED],
				{
					status: TestClockStatus.ADVANCING,
					advance_target: to,
					failure: null,
				},
			);
			expect(advancing?.status).toBe("ADVANCING");
			await enqueueTestClockAdvance(queues, { test_clock_id: clockId });
			return vi.waitFor(
				async () => {
					const clock =
						await database.internalAdapter.findTestClockById(clockId);
					if (clock?.status === "ADVANCING") throw new Error("still advancing");
					return clock!;
				},
				{ timeout: 90_000, interval: 100 },
			);
		};

		it("lists a held trial-ending email once the clock passes the reminder", async () => {
			const { clock, customer, trialEnd } = await seedTrial();
			const beforeReminder = new Date(START.getTime() + 2 * DAY_MS);
			const reminderDay = new Date(START.getTime() + 8 * DAY_MS);

			await advanceTo(clock.id, beforeReminder);
			expect(await heldEmails(clock.id)).toEqual([]);

			const settled = await advanceTo(clock.id, reminderDay);
			expect(settled.status).toBe("READY");
			const held = await vi.waitFor(
				async () => {
					const rows = await heldEmails(clock.id);
					if (rows.length === 0) throw new Error("no held email yet");
					return rows;
				},
				{ timeout: 30_000, interval: 100 },
			);

			expect(held).toHaveLength(1);
			expect(held[0]).toMatchObject({
				type: "subscription.trial_ending",
				status: EmailDeliveryStatus.HELD,
				recipient: "trial-holder@example.com",
				customer_id: customer.id,
				test_clock_id: clock.id,
				data: expect.objectContaining({ trial_end: trialEnd.getTime() / 1000 }),
			});
			expect(held[0]?.clock_time).toBeGreaterThanOrEqual(
				(START.getTime() + 7 * DAY_MS) / 1000,
			);
			expect(held[0]?.clock_time).toBeLessThanOrEqual(
				reminderDay.getTime() / 1000,
			);
			expect(sent).toEqual([]);
		}, 180_000);
	},
);
