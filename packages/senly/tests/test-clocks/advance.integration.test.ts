import { daraja } from "@senly/provider/daraja";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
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
import { enqueueTestClockAdvance } from "@/core/queue/queues/jobs";
import { resetRedis } from "@/core/redis";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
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
import { testClockEmail } from "@/test-support/test-clock-harness";

const unavailable = integrationUnavailableReason() ?? redisUnavailableReason();
const BASE_URL = "https://merchant.example";
const START = new Date("2030-01-01T00:00:00Z");
const FEB_1 = new Date("2030-02-01T00:00:00Z");
const FEB_3 = new Date("2030-02-03T00:00:00Z");
const MAR_1 = new Date("2030-03-01T00:00:00Z");
const JAN_11 = new Date("2030-01-11T00:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const ADVANCE_DEFAULT_WAIT_MS = 120_000;

const ENV_OVERRIDES = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	SENLY_SECRET:
		"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
	DARAJA_CALLBACK_TOKEN_SECRET: "dummy-advance-test-callback-secret",
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
} satisfies Record<string, string | undefined>;

describe.skipIf(unavailable !== null)(
	"test clock advance (real PostgreSQL + Redis + worker)",
	() => {
		const savedEnv: Record<string, string | undefined> = {};
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;
		let context: PaymentContext;
		let queues: InternalQueues;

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
				providers: { mobile: daraja() },
				appName: "advance-test",
				subscriptions: { upcomingRenewalDays: false },
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
				testClocks: true,
				email: testClockEmail,
			});
			context = await senly.$context;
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

		const directDeps = (
			overrides: Partial<TestClockAdvanceDeps["internalAdapter"]> = {},
		): TestClockAdvanceDeps => ({
			context,
			adapter: context.adapter,
			internalAdapter: { ...context.internalAdapter, ...overrides },
			queues,
			apiVersion: DEFAULT_VERSION,
			breakers: createProviderCircuitBreakers(context.paymentRegistry),
		});

		let seq = 0;
		const seedClock = async () => {
			seq += 1;
			const internalAdapter = database.internalAdapter;
			const clock = await internalAdapter.createTestClock({
				name: `advance-${seq}`,
				frozen_time: START,
			});
			const product = await internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${seq}`,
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
			return { clock, priceId: price.id };
		};

		let customers = 0;
		const subscribe = async (
			clock: TestClockResponse,
			priceId: string,
			options: { trialDays?: number; dueImmediately?: boolean } = {},
		) => {
			customers += 1;
			const phone =
				customers === 1
					? "+254708000001"
					: `+2547110${String(customers).padStart(5, "0")}`;
			const internalAdapter = context.internalAdapter;
			const customer = await internalAdapter.createCustomer({
				email: `advance-${customers}@example.com`,
				first_name: "Wanjiru",
				phone_number: phone,
				test_clock_id: clock.id,
			});
			const method = await internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: phone },
				provider: "mobile",
			});
			const subscription = await runWithClock(fixedClock(clock.id, START), () =>
				internalAdapter.createSubscription({
					customer_id: stripPrefix(customer.id),
					payment_method_id: stripPrefix(method.id),
					items: [{ price_id: stripPrefix(priceId), quantity: 1 }],
					...(options.dueImmediately
						? { collection_method: CollectionMethod.SEND_INVOICE }
						: {
								collection_method: CollectionMethod.SEND_INVOICE,
								days_until_due: 90,
							}),
					cancel_at_period_end: false,
				}),
			);
			const trialEnd = options.trialDays
				? new Date(START.getTime() + options.trialDays * DAY_MS)
				: null;
			await database.pool.query(
				`update subscriptions
				    set status = $2, current_period_start = $3, current_period_end = $4,
				        billing_cycle_anchor = $3, trial_start = $5, trial_end = $6
				  where id = $1`,
				[
					stripPrefix(subscription.id),
					trialEnd ? "TRIALING" : "ACTIVE",
					START,
					trialEnd ?? FEB_1,
					trialEnd ? START : null,
					trialEnd,
				],
			);
			return subscription;
		};

		const startAdvance = async (clockId: string, to: Date) => {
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
		};

		const waitForSettled = (clockId: string) =>
			vi.waitFor(
				async () => {
					const clock =
						await database.internalAdapter.findTestClockById(clockId);
					if (clock?.status === "ADVANCING") throw new Error("still advancing");
					return clock!;
				},
				{ timeout: 90_000, interval: 100 },
			);

		const invoicesFor = async (subscriptionId: string) => {
			const { rows } = await database.pool.query<{
				id: string;
				status: string;
				period_start: Date;
				created_at: Date;
			}>(
				`select id, status, period_start, created_at from invoices
				  where subscription_id = $1 order by period_start`,
				[stripPrefix(subscriptionId)],
			);
			return rows;
		};

		const clockEvents = async (clockId: string, type: string) => {
			const { rows } = await database.pool.query<{ data: TestClockResponse }>(
				"select data from events where type = $1 and object_id = $2",
				[type, stripPrefix(clockId)],
			);
			return rows;
		};

		it("issues two open renewal invoices over two months, then reports READY once", async () => {
			const { clock, priceId } = await seedClock();
			const subscription = await subscribe(clock, priceId);

			await startAdvance(clock.id, MAR_1);
			await enqueueTestClockAdvance(queues, { test_clock_id: clock.id });
			const settled = await waitForSettled(clock.id);

			expect(settled).toMatchObject({
				status: "READY",
				frozen_time: MAR_1.getTime() / 1000,
				advance_target: null,
				failure: null,
			});
			const invoices = await invoicesFor(subscription.id);
			expect(
				invoices
					.filter((row) => row.period_start.getTime() >= FEB_1.getTime())
					.map((row) => [row.period_start.toISOString(), row.status]),
			).toEqual([
				[FEB_1.toISOString(), InvoiceStatus.OPEN],
				[MAR_1.toISOString(), InvoiceStatus.OPEN],
			]);
			expect(await clockEvents(clock.id, "test_clock.ready")).toHaveLength(1);
		}, 120_000);

		it("advances to the next renewal and stops, twice in a row", async () => {
			const { clock, priceId } = await seedClock();
			const subscription = await subscribe(clock, priceId);

			const first = await senly.testClocks.advanceAndWait(clock.id, {
				next_event: true,
				timeoutMs: 90_000,
			});
			expect(first).toMatchObject({
				status: "READY",
				frozen_time: FEB_1.getTime() / 1000,
			});
			expect(
				(await invoicesFor(subscription.id)).map((row) =>
					row.period_start.toISOString(),
				),
			).not.toContain(MAR_1.toISOString());

			const second = await senly.testClocks.advanceAndWait(clock.id, {
				next_event: true,
				timeoutMs: 90_000,
			});
			expect(second).toMatchObject({
				status: "READY",
				frozen_time: MAR_1.getTime() / 1000,
			});
		}, 240_000);

		it("refuses an advance to the next event when nothing is due", async () => {
			const { clock } = await seedClock();

			await expect(
				senly.testClocks.advance({ id: clock.id, next_event: true }),
			).rejects.toMatchObject({ errorCode: "TEST_CLOCK_NO_NEXT_EVENT" });
		});

		it("runs events in time order across subscriptions", async () => {
			const { clock, priceId } = await seedClock();
			const renewing = await subscribe(clock, priceId);
			const trialing = await subscribe(clock, priceId, { trialDays: 10 });

			await startAdvance(clock.id, FEB_1);
			await enqueueTestClockAdvance(queues, { test_clock_id: clock.id });
			expect((await waitForSettled(clock.id)).status).toBe("READY");

			const trialCharge = (await invoicesFor(trialing.id)).find(
				(row) => row.period_start.getTime() === JAN_11.getTime(),
			);
			const renewal = (await invoicesFor(renewing.id)).find(
				(row) => row.period_start.getTime() === FEB_1.getTime(),
			);
			expect(trialCharge).toBeDefined();
			expect(renewal).toBeDefined();
			expect(trialCharge!.created_at.getTime()).toBeLessThan(
				renewal!.created_at.getTime(),
			);
		}, 120_000);

		it("finishes six clocks advanced at the same time", async () => {
			const seeded: {
				clock: TestClockResponse;
				subscription: { id: string };
			}[] = [];
			for (let i = 0; i < 6; i += 1) {
				const { clock, priceId } = await seedClock();
				seeded.push({ clock, subscription: await subscribe(clock, priceId) });
				await startAdvance(clock.id, MAR_1);
			}

			await Promise.all(
				seeded.map(({ clock }) =>
					enqueueTestClockAdvance(queues, { test_clock_id: clock.id }),
				),
			);

			for (const { clock, subscription } of seeded) {
				expect(await waitForSettled(clock.id)).toMatchObject({
					status: "READY",
					frozen_time: MAR_1.getTime() / 1000,
				});
				const renewals = (await invoicesFor(subscription.id)).filter(
					(row) => row.period_start.getTime() >= FEB_1.getTime(),
				);
				expect(renewals.map((row) => row.status)).toEqual([
					InvoiceStatus.OPEN,
					InvoiceStatus.OPEN,
				]);
			}
		}, 180_000);

		it("advances a full clock of 100 monthly customers two months inside the 120 s default wait", async () => {
			const { clock, priceId } = await seedClock();
			const subscriptions: { id: string }[] = [];
			for (let i = 0; i < TEST_CLOCK_CUSTOMER_LIMIT; i += 1) {
				subscriptions.push(await subscribe(clock, priceId));
			}

			const startedAt = performance.now();
			const settled = await senly.testClocks.advanceAndWait(clock.id, {
				to: MAR_1.getTime() / 1000,
			});
			const elapsedMs = performance.now() - startedAt;

			expect(settled).toMatchObject({
				status: "READY",
				frozen_time: MAR_1.getTime() / 1000,
				failure: null,
			});
			expect(elapsedMs).toBeLessThan(ADVANCE_DEFAULT_WAIT_MS);
			const { rows } = await database.pool.query<{
				status: string;
				count: string;
			}>(
				`select status, count(*)::text as count from invoices
				  where subscription_id = any($1) and period_start >= $2
				  group by status`,
				[subscriptions.map(({ id }) => stripPrefix(id)), FEB_1],
			);
			expect(rows).toEqual([
				{
					status: InvoiceStatus.OPEN,
					count: String(2 * TEST_CLOCK_CUSTOMER_LIMIT),
				},
			]);
		}, 360_000);

		it("settles FAILED on an error outside any event, then resumes without billing twice", async () => {
			const { clock, priceId } = await seedClock();
			const subscription = await subscribe(clock, priceId);
			await startAdvance(clock.id, MAR_1);

			let finds = 0;
			const failing = directDeps({
				findNextTestClockEvent: (...args) => {
					finds += 1;
					if (finds === 3)
						return Promise.reject(new Error("database went away"));
					return context.internalAdapter.findNextTestClockEvent(...args);
				},
			});
			await runTestClockAdvance(failing, clock.id);
			expect(
				await database.internalAdapter.findTestClockById(clock.id),
			).toMatchObject({
				status: "FAILED",
				frozen_time: FEB_1.getTime() / 1000,
				advance_target: null,
				failure: {
					code: "TEST_CLOCK_ADVANCE_FAILED",
					context: {
						failed_at: FEB_1.getTime() / 1000,
						event: { type: "test_clock_advance", id: clock.id },
						cause: {
							code: "INTERNAL_ERROR",
							message: "An unexpected error occurred",
						},
					},
				},
			});
			expect(await clockEvents(clock.id, "test_clock.failed")).toHaveLength(1);

			await startAdvance(clock.id, MAR_1);
			await runTestClockAdvance(directDeps(), clock.id);

			expect(
				(await database.internalAdapter.findTestClockById(clock.id))?.status,
			).toBe("READY");
			const renewals = (await invoicesFor(subscription.id)).filter(
				(row) => row.period_start.getTime() >= FEB_1.getTime(),
			);
			expect(renewals.map((row) => row.status)).toEqual([
				InvoiceStatus.OPEN,
				InvoiceStatus.OPEN,
			]);
			const { rows: intents } = await database.pool.query(
				"select id from payment_intents where test_clock_id = $1",
				[stripPrefix(clock.id)],
			);
			expect(intents).toHaveLength(0);
		}, 120_000);

		it("settles FAILED when the advance job dies with the clock still ADVANCING", async () => {
			const { clock, priceId } = await seedClock();
			await subscribe(clock, priceId);
			await startAdvance(clock.id, MAR_1);

			const moveTime = vi
				.spyOn(context.internalAdapter, "setTestClockTime")
				.mockRejectedValueOnce(new Error("database went away"));
			const transition = vi
				.spyOn(context.internalAdapter, "transitionTestClock")
				.mockRejectedValueOnce(new Error("database still away"));
			try {
				await enqueueTestClockAdvance(queues, { test_clock_id: clock.id });
				expect(await waitForSettled(clock.id)).toMatchObject({
					status: "FAILED",
					frozen_time: START.getTime() / 1000,
					advance_target: null,
					failure: {
						context: {
							event: { type: "test_clock_advance", id: clock.id },
							cause: {
								code: "INTERNAL_ERROR",
								message: "An unexpected error occurred",
							},
						},
					},
				});
			} finally {
				moveTime.mockRestore();
				transition.mockRestore();
			}
		}, 120_000);

		it("waits for work queued before the advance even when nothing is due", async () => {
			const { clock } = await seedClock();
			const customer = await database.internalAdapter.createCustomer({
				email: "before-advance@example.com",
				first_name: "Akinyi",
				phone_number: "+254711088801",
				test_clock_id: clock.id,
			});
			// STRUCTURAL: body is serialized with JSON.stringify for any route payload.
			const post = async (path: string, body: unknown) => {
				const response = await senly.handler(
					new Request(`${BASE_URL}/api/billing${path}`, {
						method: "POST",
						headers: {
							"content-type": "application/json",
							"idempotency-key": crypto.randomUUID(),
							authorization: `Bearer ${tunnelEventsToken("5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a")}`,
						},
						body: JSON.stringify(body),
					}),
				);
				// SAFETY: both routes answer with the payment intent, which carries its id.
				const json = (await response.json()) as { id: string };
				expect([200, 201], JSON.stringify(json)).toContain(response.status);
				return json;
			};
			const intent = await post("/payment_intents", {
				amount: 25_000,
				currency: Currency.KES,
				customer_id: customer.id,
			});
			const method = await context.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: "+254711088801" },
				provider: "mobile",
			});
			await post(`/payment_intents/${intent.id}/confirm`, {
				payment_method: { id: method.id },
			});

			await startAdvance(clock.id, new Date(START.getTime() + 60_000));
			await runTestClockAdvance(directDeps(), clock.id);
			expect(
				(await database.internalAdapter.findTestClockById(clock.id))?.status,
			).toBe("READY");
			expect(
				(await database.internalAdapter.findPaymentIntentById(intent.id))
					?.status,
			).toBe(PaymentIntentStatus.SUCCEEDED);
		}, 120_000);

		it("leaves no wall-time delayed job for a clocked renewal or reminder", async () => {
			const { clock, priceId } = await seedClock();
			const pending = await subscribe(clock, priceId);
			const overdue = await subscribe(clock, priceId, {
				dueImmediately: true,
			});

			await startAdvance(clock.id, FEB_3);
			await enqueueTestClockAdvance(queues, { test_clock_id: clock.id });
			expect((await waitForSettled(clock.id)).status).toBe("READY");
			expect(
				(await database.internalAdapter.findSubscriptionById(overdue.id))
					?.status,
			).toBe(SubscriptionStatus.PAST_DUE);
			const renewal = (await invoicesFor(overdue.id)).find(
				(row) => row.period_start.getTime() === FEB_1.getTime(),
			);
			expect(
				await database.internalAdapter.findInvoiceById(renewal!.id),
			).toMatchObject({
				status: InvoiceStatus.OPEN,
				attempt_count: 0,
				next_payment_attempt: null,
			});

			const { rows: intents } = await database.pool.query<{ id: string }>(
				"select id from payment_intents where test_clock_id = $1",
				[stripPrefix(clock.id)],
			);
			const rowIds = [
				pending.id,
				overdue.id,
				...intents.map((row) => row.id),
			].map(stripPrefix);
			const delayed = (
				await Promise.all(
					[queues.payment, queues.invoice, queues.subscription].map((queue) =>
						queue.getDelayed(),
					),
				)
			).flat();
			expect(
				delayed
					.filter((job) =>
						rowIds.some((id) => JSON.stringify(job.data).includes(id)),
					)
					.map((job) => job.id),
			).toEqual([]);
		}, 120_000);

		it("marks the clock FAILED at the failing event, then resumes on the next advance", async () => {
			const { clock, priceId } = await seedClock();
			const subscription = await subscribe(clock, priceId);

			let crashes = 1;
			await startAdvance(clock.id, MAR_1);
			await runTestClockAdvance(
				directDeps({
					findSubscriptionById: (...args) => {
						if (crashes > 0) {
							crashes -= 1;
							return Promise.reject(new Error("renewal handler crashed"));
						}
						return context.internalAdapter.findSubscriptionById(...args);
					},
				}),
				clock.id,
			);
			const failed = (await database.internalAdapter.findTestClockById(
				clock.id,
			))!;

			expect(failed.status).toBe("FAILED");
			expect(failed.frozen_time).toBe(FEB_1.getTime() / 1000);
			expect(failed.failure).toMatchObject({
				code: "TEST_CLOCK_ADVANCE_FAILED",
				context: {
					test_clock_id: clock.id,
					failed_at: FEB_1.getTime() / 1000,
					event: { type: "renewal", id: subscription.id },
					cause: { message: "An unexpected error occurred" },
				},
			});
			expect(JSON.stringify(failed)).not.toContain("renewal handler crashed");
			const failedEvents = await clockEvents(clock.id, "test_clock.failed");
			expect(failedEvents).toHaveLength(1);
			expect(failedEvents[0]!.data.failure).toEqual(failed.failure);

			await startAdvance(clock.id, MAR_1);
			await enqueueTestClockAdvance(queues, { test_clock_id: clock.id });
			expect(await waitForSettled(clock.id)).toMatchObject({
				status: "READY",
				frozen_time: MAR_1.getTime() / 1000,
				failure: null,
			});
			const renewals = (await invoicesFor(subscription.id)).filter(
				(row) => row.period_start.getTime() >= FEB_1.getTime(),
			);
			expect(renewals.map((row) => row.status)).toEqual([
				InvoiceStatus.OPEN,
				InvoiceStatus.OPEN,
			]);
		}, 120_000);

		it("skips an event whose handler makes no progress instead of looping", async () => {
			const { clock } = await seedClock();
			const internalAdapter = database.internalAdapter;
			const customer = await internalAdapter.createCustomer({
				email: "reminder@example.com",
				first_name: "Otieno",
				phone_number: "+254711099999",
				test_clock_id: clock.id,
			});
			const invoice = await internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await database.pool.query(
				`update invoices
				    set status = 'OPEN', number = 'INV-' || substr(md5(id::text), 1, 8), subtotal = 10000, total = 10000, amount_due = 10000,
				        finalized_at = $2, due_date = $3, customer_email = 'reminder@example.com'
				  where id = $1`,
				[
					stripPrefix(invoice.id),
					START,
					new Date(START.getTime() + 10 * DAY_MS),
				],
			);

			await startAdvance(clock.id, FEB_1);
			await runTestClockAdvance(
				directDeps({ findInvoicePaymentToken: () => Promise.resolve(null) }),
				clock.id,
			);

			expect(
				await database.internalAdapter.findTestClockById(clock.id),
			).toMatchObject({
				status: "READY",
				frozen_time: FEB_1.getTime() / 1000,
			});
			expect(
				(await database.internalAdapter.findInvoiceById(invoice.id))
					?.attempt_count,
			).toBe(0);
		}, 120_000);
	},
);
