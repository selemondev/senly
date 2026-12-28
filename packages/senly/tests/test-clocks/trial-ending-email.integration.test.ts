import type { SendParams } from "@senly/email";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	CollectionMethod,
	Currency,
	Price,
	Product,
	TestClockStatus,
} from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { fixedClock, runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import { enqueueTestClockAdvance } from "@/core/queue/queues/jobs";
import { resetRedis } from "@/core/redis";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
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
const BASE_URL = "https://merchant.example";
const START = new Date("2030-01-01T00:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

const ENV_OVERRIDES = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	SENLY_SECRET:
		"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
} satisfies Record<string, string | undefined>;

describe.skipIf(unavailable !== null)(
	"trial-ending email on a test clock (real PostgreSQL + Redis + workers)",
	() => {
		const savedEnv: Record<string, string | undefined> = {};
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;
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
				appName: "clock-email-test",
				subscriptions: { upcomingRenewalDays: false },
				providers: { mobile: testDarajaProvider(darajaFixtureEnv()) },
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				billingTimeZone: "Africa/Nairobi",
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
			await senly.$context;
			queues = (await senly.$queues)!;
		}, 120_000);

		afterAll(async () => {
			await senly?.close();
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
			const { internalAdapter } = await senly.$context;
			const clock = await internalAdapter.createTestClock({
				name: "trial-email",
				frozen_time: START,
			});
			const product = await internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: "Pro",
					type: Product.SERVICE,
				}),
			);
			const price = await internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 150_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const customer = await internalAdapter.createCustomer({
				email: "wanjiru@example.com",
				first_name: "Wanjiru",
				phone_number: "+254708000077",
				test_clock_id: clock.id,
			});
			const method = await internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: "+254708000077" },
				provider: "mobile",
			});
			const subscription = await runWithClock(fixedClock(clock.id, START), () =>
				internalAdapter.createSubscription({
					customer_id: stripPrefix(customer.id),
					payment_method_id: stripPrefix(method.id),
					items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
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
			return { clock };
		};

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

		it("sends the trial-ending email through the email adapter with the simulated trial end", async () => {
			const { clock } = await seedTrial();

			await advanceTo(clock.id, new Date(START.getTime() + 2 * DAY_MS));
			expect(sent).toEqual([]);

			const settled = await advanceTo(
				clock.id,
				new Date(START.getTime() + 8 * DAY_MS),
			);
			expect(settled.status).toBe("READY");
			await vi.waitFor(
				() => {
					if (sent.length === 0) throw new Error("no email sent yet");
				},
				{ timeout: 30_000, interval: 100 },
			);

			expect(sent).toHaveLength(1);
			expect(sent[0]?.to).toBe("wanjiru@example.com");
			expect(sent[0]?.text).toContain("The trial ends on 11 January 2030.");
		}, 180_000);
	},
);
