import { TestClockAdvanceFailedError } from "@senly/errors";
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

import { apiErrorType } from "@/core/api/utils/error-type";
import type { JsonRecordValue } from "@/core/db/adapters/internal/adapter-types";
import { stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import { tunnelEventsToken } from "@/core/security";
import { latestAllowedAdvance } from "@/core/test-clocks";
import { TEST_CLOCK_OUTCOMES } from "@/core/test-clocks/outcomes";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { DEFAULT_VERSION } from "@/core/utils/version";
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
const JAN_1_2030 = Date.UTC(2030, 0, 1) / 1000;
const DAY = 86_400;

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

type Body = Record<string, JsonRecordValue>;

describe.skipIf(unavailable !== null)(
	"test clocks API (real PostgreSQL + Redis + worker)",
	() => {
		const savedEnv: Record<string, string | undefined> = {};
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;
		let context: PaymentContext;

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
				appName: "test-clocks-api",
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
				testClocks: true,
			});
			context = await senly.$context;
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

		const request = async (method: string, path: string, body?: Body) => {
			const response = await senly.handler(
				new Request(`${BASE_URL}/api/billing${path}`, {
					method,
					headers: {
						"content-type": "application/json",
						"idempotency-key": crypto.randomUUID(),
						authorization: `Bearer ${tunnelEventsToken("5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a")}`,
					},
					...(body !== undefined && { body: JSON.stringify(body) }),
				}),
			);
			return { status: response.status, json: await response.json() };
		};

		const createClock = async (frozenTime = JAN_1_2030) => {
			const { status, json } = await request("POST", "/test_clocks", {
				name: "api test",
				frozen_time: frozenTime,
			});
			expect(status).toBe(201);
			// SAFETY: POST /test_clocks returns the created test clock object when status is 201.
			return json as { id: string; frozen_time: number };
		};

		const expectApiError = (
			result: { status: number; json: unknown },
			status: number,
			code: string,
			context: Body,
		) => {
			expect(result.status).toBe(status);
			expect(result.json).toMatchObject({
				error: {
					type: apiErrorType(status),
					code,
					status,
					message: expect.any(String),
					context,
				},
			});
		};

		let seq = 0;
		const seedCustomer = (testClockId?: string) => {
			seq += 1;
			return context.internalAdapter.createCustomer({
				email: `api-clock-${seq}@example.com`,
				first_name: "Wanjiku",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
				test_clock_id: testClockId,
			});
		};

		const seedOpenInvoice = async (
			customerId: string,
			number: string,
			amount: number,
		) => {
			const invoice = await context.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await database.pool.query(
				`update invoices
				   set status = 'OPEN', number = $2, subtotal = $3, total = $3, amount_due = $3,
				       finalized_at = now(), updated_at = now()
				 where id = $1`,
				[stripPrefix(invoice.id), number, amount],
			);
			return invoice;
		};

		it("creates, retrieves, lists and deletes a clock", async () => {
			const clock = await createClock();
			expect(clock).toMatchObject({
				object: "test_clock",
				name: "api test",
				frozen_time: JAN_1_2030,
				status: "READY",
				advance_target: null,
				failure: null,
			});
			expect(clock.id).toMatch(/^clock_/);

			const retrieved = await request("GET", `/test_clocks/${clock.id}`);
			expect(retrieved.json).toEqual(clock);

			const listed = await request("GET", "/test_clocks?limit=100");
			expect(listed.json).toMatchObject({
				object: "list",
				url: "/api/billing/test_clocks",
			});
			// SAFETY: GET /test_clocks returns a list envelope with a data array of test clocks.
			const listedBody = listed.json as { data: { id: string }[] };
			expect(listedBody.data.map((row) => row.id)).toContain(clock.id);

			const deleted = await request("DELETE", `/test_clocks/${clock.id}`);
			expect(deleted.json).toEqual({
				id: clock.id,
				object: "test_clock",
				deleted: true,
			});
			expectApiError(
				await request("GET", `/test_clocks/${clock.id}`),
				404,
				"TEST_CLOCK_NOT_FOUND",
				{ test_clock_id: clock.id },
			);
		});

		it("rejects advancing to a time at or before the clock's time", async () => {
			const clock = await createClock();
			expectApiError(
				await request("POST", `/test_clocks/${clock.id}/advance`, {
					to: JAN_1_2030,
				}),
				400,
				"TEST_CLOCK_TIME_BACKWARDS",
				{
					test_clock_id: clock.id,
					frozen_time: JAN_1_2030,
					requested_to: JAN_1_2030,
				},
			);
		});

		it("limits an advance to two years when the clock has no subscriptions", async () => {
			const clock = await createClock();
			const allowed = latestAllowedAdvance({
				frozenTime: new Date(JAN_1_2030 * 1000),
				shortestInterval: null,
				zone: "UTC",
			});
			const latestAllowedTo = allowed.at.getTime() / 1000;
			expectApiError(
				await request("POST", `/test_clocks/${clock.id}/advance`, {
					to: latestAllowedTo + 1,
				}),
				400,
				"TEST_CLOCK_ADVANCE_TOO_FAR",
				{
					test_clock_id: clock.id,
					requested_to: latestAllowedTo + 1,
					latest_allowed_to: latestAllowedTo,
					limit: "two_years",
				},
			);
		});

		it("limits an advance to two periods of the shortest subscription interval", async () => {
			const jan31 = Date.UTC(2030, 0, 31) / 1000;
			const clock = await createClock(jan31);
			const customer = await seedCustomer(clock.id);
			const product = await context.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: "Monthly plan",
					type: Product.SERVICE,
				}),
			);
			const price = await context.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 30_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const subscription = await request("POST", "/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			expect(subscription.status).toBe(201);

			const mar31 = Date.UTC(2030, 2, 31) / 1000;
			expectApiError(
				await request("POST", `/test_clocks/${clock.id}/advance`, {
					to: mar31 + 1,
				}),
				400,
				"TEST_CLOCK_ADVANCE_TOO_FAR",
				{ latest_allowed_to: mar31, limit: "two_billing_periods" },
			);
		});

		it("refuses to advance or delete a clock that is already advancing", async () => {
			const clock = await createClock();
			const target = new Date((JAN_1_2030 + DAY) * 1000);
			await context.internalAdapter.transitionTestClock(
				clock.id,
				[TestClockStatus.READY],
				{
					status: TestClockStatus.ADVANCING,
					advance_target: target,
				},
			);
			const conflict = {
				test_clock_id: clock.id,
				advance_target: JAN_1_2030 + DAY,
			};
			expectApiError(
				await request("POST", `/test_clocks/${clock.id}/advance`, {
					to: JAN_1_2030 + 2 * DAY,
				}),
				409,
				"TEST_CLOCK_ADVANCING",
				conflict,
			);
			expectApiError(
				await request("DELETE", `/test_clocks/${clock.id}`),
				409,
				"TEST_CLOCK_ADVANCING",
				conflict,
			);
		});

		it("puts a customer on a clock, caps a clock at 100 customers and never moves one", async () => {
			const clock = await createClock();
			const created = await request("POST", "/customers", {
				email: "on-clock@example.com",
				first_name: "Otieno",
				test_clock_id: clock.id,
			});
			expect(created.status).toBe(201);
			// SAFETY: POST /customers returns the created customer object when status is 201.
			const customer = created.json as { id: string; test_clock_id: string };
			expect(customer.test_clock_id).toBe(clock.id);

			expectApiError(
				await request("PUT", `/customers/${customer.id}`, {
					test_clock_id: null,
				}),
				400,
				"TEST_CLOCK_CUSTOMER_IMMUTABLE",
				{ customer_id: customer.id, test_clock_id: clock.id },
			);

			for (let index = 1; index < 100; index += 1) {
				await seedCustomer(clock.id);
			}
			expectApiError(
				await request("POST", "/customers", {
					email: "one-too-many@example.com",
					first_name: "Kamau",
					test_clock_id: clock.id,
				}),
				400,
				"TEST_CLOCK_CUSTOMER_LIMIT",
				{ test_clock_id: clock.id, limit: 100 },
			);
		}, 60_000);

		it("queues valid outcomes and rejects unknown ones", async () => {
			const clock = await createClock();
			expectApiError(
				await request("POST", `/test_clocks/${clock.id}/outcomes`, {
					outcomes: [{ kind: "payment", network: "mpesa", outcome: "maybe" }],
				}),
				400,
				"INVALID_TEST_CLOCK_OUTCOME",
				{ outcome: "maybe", allowed: [...TEST_CLOCK_OUTCOMES] },
			);
			const queued = await request(
				"POST",
				`/test_clocks/${clock.id}/outcomes`,
				{
					outcomes: [
						{
							kind: "payment",
							network: "mpesa",
							outcome: "insufficient_funds",
						},
						{ kind: "refund", network: "mpesa", outcome: "success" },
					],
				},
			);
			expect(queued.status).toBe(200);
			expect(queued.json).toMatchObject({
				outcome_queue: [
					{
						kind: "payment",
						network: "mpesa",
						outcome: "insufficient_funds",
					},
					{ kind: "refund", network: "mpesa", outcome: "success" },
				],
			});
		});

		it("pays a clock's invoice by transfer and refuses a real-time customer's account", async () => {
			const clock = await createClock();
			const realTime = await seedCustomer();
			await seedOpenInvoice(realTime.id, "INVREAL0001", 10_000);
			expectApiError(
				await request("POST", `/test_clocks/${clock.id}/transfers`, {
					network: "mpesa",
					account: "INVREAL0001",
					amount: 10_000,
					payer: "254708000001",
				}),
				400,
				"TEST_CLOCK_ACCOUNT_NOT_ON_CLOCK",
				{
					test_clock_id: clock.id,
					account: "INVREAL0001",
					customer_id: realTime.id,
				},
			);
			expectApiError(
				await request("POST", `/test_clocks/${clock.id}/transfers`, {
					network: "mpesa",
					account: " INVREAL0001",
					amount: 10_000,
					payer: "254708000001",
				}),
				400,
				"TEST_CLOCK_ACCOUNT_NOT_ON_CLOCK",
				{
					test_clock_id: clock.id,
					account: "INVREAL0001",
					customer_id: realTime.id,
				},
			);
			const outsideReference = realTime.account_reference ?? "";
			expectApiError(
				await request("POST", `/test_clocks/${clock.id}/transfers`, {
					network: "mpesa",
					account: outsideReference,
					amount: 10_000,
					payer: "254708000001",
				}),
				400,
				"TEST_CLOCK_ACCOUNT_NOT_ON_CLOCK",
				{
					test_clock_id: clock.id,
					account: outsideReference,
					customer_id: realTime.id,
				},
			);
			expect(
				(
					await database.pool.query(
						"select id from payment_receipts where payment_reference = $1",
						[outsideReference],
					)
				).rows,
			).toEqual([]);

			const clocked = await seedCustomer(clock.id);
			const invoice = await seedOpenInvoice(clocked.id, "INVCLOCK001", 10_000);
			const paid = await request("POST", `/test_clocks/${clock.id}/transfers`, {
				network: "mpesa",
				account: "INVCLOCK001",
				amount: 10_000,
				payer: "254708000001",
			});
			expect(paid.status).toBe(200);
			expect(paid.json).toMatchObject({
				network: "mpesa",
				trans_id: expect.any(String),
				accepted: true,
				provider_code: "0",
				matched: true,
				invoice_id: invoice.id,
			});
			expect(
				(
					await database.pool.query(
						"select simulated from payment_receipts where provider_transaction_id = $1",
						[paid.json.trans_id],
					)
				).rows,
			).toEqual([{ simulated: true }]);

			const unknown = await request(
				"POST",
				`/test_clocks/${clock.id}/transfers`,
				{
					network: "mpesa",
					account: "NOSUCHACCOUNT",
					amount: 500,
					payer: "254708000001",
				},
			);
			expect(unknown.status).toBe(200);
			expect(unknown.json).toMatchObject({
				network: "mpesa",
				accepted: false,
				provider_code: "C2B00012",
				matched: false,
				invoice_id: null,
			});
		}, 60_000);

		it("advanceAndWait resolves with the READY clock once the worker finishes", async () => {
			const clock = await createClock();
			const ready = await senly.testClocks.advanceAndWait(clock.id, {
				to: JAN_1_2030 + DAY,
				timeoutMs: 30_000,
			});
			expect(ready).toMatchObject({
				id: clock.id,
				status: "READY",
				frozen_time: JAN_1_2030 + DAY,
				advance_target: null,
			});
		}, 60_000);

		it("advanceAndWait throws TEST_CLOCK_ADVANCE_FAILED with the stored failure", async () => {
			const clock = await createClock();
			const missingInvoice = "in_01923f3a-7c2e-7000-8000-00000000dead";
			const findNext = context.internalAdapter.findNextTestClockEvent;
			const findInvoice = context.internalAdapter.findInvoiceById;
			let handled = false;
			const nextSpy = vi
				.spyOn(context.internalAdapter, "findNextTestClockEvent")
				.mockImplementation(async (testClockId, notAfter) => {
					if (testClockId !== clock.id || handled) {
						return findNext(testClockId, notAfter);
					}
					return {
						type: "invoice_reminder",
						at: new Date((JAN_1_2030 + 3600) * 1000),
						invoice_id: missingInvoice,
					};
				});
			const invoiceSpy = vi
				.spyOn(context.internalAdapter, "findInvoiceById")
				.mockImplementation(async (id, ...rest) => {
					if (id === missingInvoice) {
						handled = true;
						throw new Error("reminder failed");
					}
					return findInvoice(id, ...rest);
				});

			try {
				let failure: Error | null = null;
				try {
					await senly.testClocks.advanceAndWait(clock.id, {
						to: JAN_1_2030 + DAY,
						timeoutMs: 30_000,
					});
				} catch (error) {
					if (error instanceof Error) failure = error;
					else throw error;
				}
				expect(failure).toBeInstanceOf(TestClockAdvanceFailedError);
				const stored = await context.internalAdapter.findTestClockById(
					clock.id,
				);
				expect(stored?.status).toBe("FAILED");
				expect(failure).toMatchObject({
					errorCode: "TEST_CLOCK_ADVANCE_FAILED",
					context: stored?.failure?.context,
				});
				expect(stored?.failure?.context).toMatchObject({
					test_clock_id: clock.id,
					event: { type: "invoice_reminder", id: missingInvoice },
				});
			} finally {
				nextSpy.mockRestore();
				invoiceSpy.mockRestore();
			}
		}, 60_000);
	},
);
