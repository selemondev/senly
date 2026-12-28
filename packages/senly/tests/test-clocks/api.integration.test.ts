import { TestClockAdvanceFailedError } from "@senly/errors";
import { definePaymentProvider, defineProviderError } from "@senly/provider";
import { daraja } from "@senly/provider/daraja";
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
import { fixedClock, runWithClock } from "@/core/context/clock";
import type { JsonRecordValue } from "@/core/db/adapters/internal/adapter-types";
import { stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import { attemptSendJobId } from "@/core/queue/queues/jobs";
import {
	handleAttemptCheck,
	handleAttemptSend,
} from "@/core/queue/workers/neutral-payment-jobs";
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

const walletErrors = defineProviderError("wallet", {
	cancelled: {
		code: "transaction_cancelled",
		message: "Payment cancelled.",
		action: "Retry.",
		match: { collect: ["cancel"] },
	},
});
const simulatedWallet = definePaymentProvider({
	id: "wallet",
	name: "Wallet",
	version: 1,
	errors: walletErrors,
	paymentErrors: () => ({
		providerId: "wallet",
		codes: walletErrors.codes,
		fallback: "unknown_error",
	}),
	methods: {
		bank: {
			network: "cashbank",
			type: "bank",
			name: "Bank",
			currencies: ["KES"],
			flow: "HOSTED",
		},
		phonewallet: {
			network: "phonewallet",
			type: "mobile_money",
			name: "Wallet prompt",
			currencies: ["UGX", "KES"],
			flow: "PUSH_PROMPT",
			simulation: {
				transfer: {
					accepted: "ok",
					invalidAccount: "missing",
					invalidAmount: "amount",
				},
				outcome: () => "success",
				failures: {
					insufficient_funds: "funds",
					no_response: "timeout",
					cancelled: "cancel",
					wrong_pin: "pin",
				},
			},
		},
	},
	callbacks: { event: { kind: "event", path: "/event", method: "POST" } },
	create() {
		return {
			account: "real-wallet",
			collect: {
				async send() {
					throw new Error("A clock reached the real send port.");
				},
				async query() {
					throw new Error("A clock reached the real query port.");
				},
			},
			callbacks: {
				event: {
					verify: async () => false,
					handle: async () => {
						throw new Error("Unexpected event");
					},
				},
			},
		};
	},
});
const unavailable = integrationUnavailableReason() ?? redisUnavailableReason();
const BASE_URL = "https://merchant.example";
const JAN_1_2030 = Date.UTC(2030, 0, 1) / 1000;
const DAY = 86_400;

const ENV_OVERRIDES = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	SENLY_SECRET:
		"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
	DARAJA_CALLBACK_TOKEN_SECRET: "test-only-token-secret-for-this-clock",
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

		const blockedRequest = vi.fn(async () => {
			throw new Error("No provider network calls on test clocks.");
		});
		beforeAll(async () => {
			for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
				savedEnv[key] = process.env[key];
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			vi.stubGlobal("fetch", blockedRequest);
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
				providers: { mobile: daraja(), wallet: simulatedWallet() },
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
			vi.unstubAllGlobals();
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			expect(blockedRequest).not.toHaveBeenCalled();
		}, 120_000);

		const request = async (
			method: string,
			path: string,
			body?: Body,
			key: string = crypto.randomUUID(),
		) => {
			const response = await senly.handler(
				new Request(`${BASE_URL}/api/billing${path}`, {
					method,
					headers: {
						"content-type": "application/json",
						"idempotency-key": key,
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
				account: "invclock001",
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

		it("credits a normalized account once per clock and refuses changed details", async () => {
			const clock = await createClock();
			const other = await createClock();
			const customer = await seedCustomer(clock.id);
			const account = customer.account_reference!.toLowerCase();
			const transfer = (id: string, amount: number) =>
				request(
					"POST",
					"/test_clocks/" + id + "/transfers",
					{ network: "mpesa", account, amount, payer: "254708000001" },
					"account-replay",
				);
			const [first, second] = await Promise.all([
				transfer(clock.id, 500),
				transfer(clock.id, 500),
			]);
			expect(first.json).toMatchObject({
				accepted: true,
				matched: false,
				invoice_id: null,
			});
			expect(second.json).toEqual(first.json);
			expect((await transfer(clock.id, 600)).status).toBe(422);
			expect((await transfer(other.id, 500)).json).toMatchObject({
				error: { code: "TEST_CLOCK_ACCOUNT_NOT_ON_CLOCK" },
			});
			expect(
				(
					await database.pool.query(
						"select amount::int,currency,simulated,extract(epoch from occurred_at)::int as at from payment_receipts where provider_transaction_id=$1",
						[first.json.trans_id],
					)
				).rows,
			).toEqual([
				{ amount: 500, currency: "KES", simulated: true, at: JAN_1_2030 },
			]);
			expect(
				(
					await database.pool.query(
						"select id from payment_intents where customer_id=$1 and test_clock_id=$2",
						[stripPrefix(customer.id), stripPrefix(clock.id)],
					)
				).rowCount,
			).toBe(1);
		}, 30000);
		it("binds an incoming transfer key to one network across providers", async () => {
			const clock = await createClock();
			const customer = await seedCustomer(clock.id);
			const body = {
				account: customer.account_reference!,
				amount: 500,
				payer: "+254708000001",
				asset: "KES",
			};
			const path = "/test_clocks/" + clock.id + "/transfers";
			const deposit = await request(
				"POST",
				path,
				{ ...body, network: "mpesa" },
				"mixed-transfer",
			);
			expect(deposit.json).toMatchObject({ accepted: true });
			const conflicting = await request(
				"POST",
				path,
				{ ...body, network: "phonewallet" },
				"mixed-transfer",
			);
			expect(conflicting.status, JSON.stringify(conflicting.json)).toBe(422);
			expect(
				(await context.internalAdapter.findCustomerById(customer.id))?.balances,
			).toMatchObject({ KES: 500 });
		});
		it("replays a rejected incoming transfer even after the account appears", async () => {
			const clock = await createClock();
			const customer = await seedCustomer(clock.id);
			const submit = () =>
				request(
					"POST",
					"/test_clocks/" + clock.id + "/transfers",
					{
						network: "mpesa",
						account: "INVKEYRETRY",
						amount: 500,
						payer: "254708000001",
					},
					"rejected-transfer",
				);
			const rejected = await submit();
			expect(rejected.json).toMatchObject({
				accepted: false,
				provider_code: "C2B00012",
			});
			const invoice = await seedOpenInvoice(customer.id, "INVKEYRETRY", 500);
			expect((await submit()).json).toEqual(rejected.json);
			expect(
				(await context.internalAdapter.findInvoiceById(invoice.id))?.amount_due,
			).toBe(500);
		});
		it("keeps incoming transfer notifications on the same frozen clock after commit", async () => {
			const clock = await createClock();
			const customer = await seedCustomer(clock.id);
			const { currentClock } = await import("@/core/context/clock");
			const seen = new Set<string | null>();
			const lookup = context.internalAdapter.findWebhookDeliveriesByEvent;
			const hook = vi
				.spyOn(context.internalAdapter, "findWebhookDeliveriesByEvent")
				.mockImplementation(async (id) => {
					seen.add(currentClock().testClockId);
					return lookup(id);
				});
			try {
				const reply = await request(
					"POST",
					"/test_clocks/" + clock.id + "/transfers",
					{
						network: "mpesa",
						account: customer.account_reference!,
						amount: 500,
						payer: "254708000001",
					},
				);
				expect(reply.json).toMatchObject({ accepted: true });
				expect([...seen]).toEqual([clock.id]);
			} finally {
				hook.mockRestore();
			}
		});
		it("refuses a partial transfer and preserves the earlier deposit on full payment", async () => {
			const clock = await createClock();
			const customer = await seedCustomer(clock.id);
			const pay = (account: string, amount: number) =>
				request("POST", "/test_clocks/" + clock.id + "/transfers", {
					network: "mpesa",
					account,
					amount,
					payer: "254708000001",
				});
			expect((await pay(customer.account_reference!, 500)).json).toMatchObject({
				accepted: true,
			});
			const invoice = await seedOpenInvoice(customer.id, "INVPARTIAL", 1000);
			expect((await pay("INVPARTIAL", 300)).json).toMatchObject({
				accepted: false,
				provider_code: "C2B00013",
			});
			expect(
				await context.internalAdapter.findInvoiceById(invoice.id),
			).toMatchObject({ amount_due: 1000, amount_paid: 0, status: "OPEN" });
			expect(
				(await context.internalAdapter.findCustomerById(customer.id))?.balances,
			).toMatchObject({ KES: 500 });
			expect((await pay("INVPARTIAL", 1100)).json).toMatchObject({
				accepted: false,
				provider_code: "C2B00013",
			});
			expect((await pay("INVPARTIAL", 1000)).json).toMatchObject({
				accepted: true,
				matched: true,
				invoice_id: invoice.id,
			});
			expect((await pay("INVPARTIAL", 1000)).json).toMatchObject({
				accepted: false,
				provider_code: "C2B00014",
			});
			expect(
				(await context.internalAdapter.findCustomerById(customer.id))?.balances,
			).toMatchObject({ KES: 500 });
		});
		it("refuses an off-step transfer without posting money", async () => {
			const clock = await createClock();
			const customer = await seedCustomer(clock.id);
			const reply = await request(
				"POST",
				"/test_clocks/" + clock.id + "/transfers",
				{
					network: "mpesa",
					account: customer.account_reference!,
					amount: 501,
					payer: "254708000001",
				},
			);
			expect(reply.json).toMatchObject({
				accepted: false,
				provider_code: "C2B00013",
				matched: false,
			});
			expect(
				(
					await database.pool.query(
						"select id from payment_receipts where provider_transaction_id=$1",
						[reply.json.trans_id],
					)
				).rowCount,
			).toBe(0);
		});
		it.each([
			["success", "mobile", "mpesa"],
			["cancelled", "mobile", "mpesa"],
			["success", "wallet", "phonewallet"],
			["cancelled", "wallet", "phonewallet"],
		] as const)(
			"runs the queued %s outcome for %s on %s",
			async (outcome, provider, network) => {
				const clock = await createClock();
				const customer = await seedCustomer(clock.id);
				const method = await context.internalAdapter.createPaymentMethod({
					customer_id: customer.id,
					payer: {
						type: "phone",
						value: outcome === "success" ? "+254708000004" : "+254708000001",
					},
					provider,
				});
				const invoice = await seedOpenInvoice(
					customer.id,
					"PROMPT" + seq,
					10000,
				);
				await context.internalAdapter.pushTestClockOutcomes(clock.id, [
					{ kind: "payment", network, outcome },
				]);
				const paid = await request("POST", "/invoices/" + invoice.id + "/pay", {
					payment_method_id: method.id,
				});
				expect(paid.status, JSON.stringify(paid.json)).toBe(200);
				const intentId = paid.json.payment_intent_id;
				expect(intentId).toBeTruthy();
				await vi.waitFor(
					async () => {
						const intent =
							await context.internalAdapter.findPaymentIntentById(intentId);
						expect(intent?.test_clock_id).toBe(clock.id);
						if (outcome === "cancelled")
							expect(intent?.latest_attempt?.last_error).toMatchObject({
								code: "transaction_cancelled",
								provider_code: provider === "wallet" ? "cancel" : "1032",
							});
						expect(intent?.status).toBe(
							outcome === "success" ? "SUCCEEDED" : "REQUIRES_CONFIRMATION",
						);
					},
					{ timeout: 6500, interval: 100 },
				);
				expect(
					(await context.internalAdapter.findTestClockById(clock.id))
						?.outcome_queue,
				).toHaveLength(0);
				expect(
					(await context.internalAdapter.findInvoiceById(invoice.id))?.status,
				).toBe(outcome === "success" ? "PAID" : "OPEN");
				const receipts = await database.pool.query(
					"select amount::int,currency,simulated,extract(epoch from occurred_at)::int as at from payment_receipts where payment_intent_id=$1",
					[stripPrefix(intentId)],
				);
				expect(receipts.rows).toEqual(
					outcome === "success"
						? [
								{
									amount: 10000,
									currency: "KES",
									simulated: true,
									at: JAN_1_2030,
								},
							]
						: [],
				);
			},
			30000,
		);

		it.each([
			["2", "insufficient_funds", "1"],
			["3", "customer_unreachable", "1037"],
			["4", "transaction_cancelled", "1032"],
			["5", "invalid_pin", "2001"],
		] as const)(
			"uses the registered %s phone outcome and permits a successful retry after %s",
			async (suffix, code, provider_code) => {
				const clock = await createClock();
				const customer = await seedCustomer(clock.id);
				const store = context.internalAdapter;
				const method = await store.createPaymentMethod({
					customer_id: customer.id,
					payer: { type: "phone", value: "+25470800000" + suffix },
					provider: "mobile",
				});
				const invoice = await seedOpenInvoice(
					customer.id,
					"DEFAULT" + seq,
					10000,
				);
				const pay = () =>
					request("POST", "/invoices/" + invoice.id + "/pay", {
						payment_method_id: method.id,
					});
				const first = await pay();
				expect(first.status).toBe(200);
				const read = () =>
					store.findPaymentIntentById(first.json.payment_intent_id);
				if (suffix === "3") {
					await vi.waitFor(
						async () => {
							expect((await read())?.latest_attempt?.status).toBe("PENDING");
						},
						{ timeout: 4500, interval: 100 },
					);
					await senly.testClocks.advanceAndWait(clock.id, {
						to: clock.frozen_time + 5 * 60,
						timeoutMs: 10_000,
					});
				}
				await vi.waitFor(
					async () => {
						const failed = await read();
						expect(failed?.latest_attempt?.last_error).toMatchObject({
							code,
							provider_code,
						});
						expect(failed?.status).toBe("REQUIRES_CONFIRMATION");
					},
					{ timeout: 4500, interval: 100 },
				);
				await store.pushTestClockOutcomes(clock.id, [
					{ kind: "payment", network: "mpesa", outcome: "success" },
				]);
				const retry = await pay();
				expect(retry.status, JSON.stringify(retry.json)).toBe(200);
				expect(retry.json.payment_intent_id).toBe(first.json.payment_intent_id);
				await vi.waitFor(
					async () => {
						expect((await store.findInvoiceById(invoice.id))?.status).toBe(
							"PAID",
						);
					},
					{ timeout: 4500, interval: 100 },
				);
			},
			30000,
		);

		it.each(["issue", "query", "wrong-clock"] as const)(
			"recovers a simulated send interrupted at %s",
			async (stage) => {
				const queue = context.internalQueues!.payment;
				const store = context.internalAdapter;
				const clock = await createClock();
				const customer = await seedCustomer(clock.id);
				const method = await store.createPaymentMethod({
					customer_id: customer.id,
					payer: { type: "phone", value: "+254708000004" },
					provider: "mobile",
				});
				const invoice = await seedOpenInvoice(
					customer.id,
					"RETRY" + seq,
					10000,
				);
				await store.pushTestClockOutcomes(clock.id, [
					{ kind: "payment", network: "mpesa", outcome: "success" },
					{ kind: "payment", network: "mpesa", outcome: "cancelled" },
				]);
				await queue.pause();
				try {
					const paid = await request(
						"POST",
						"/invoices/" + invoice.id + "/pay",
						{ payment_method_id: method.id },
					);
					const intent = await store.findPaymentIntentById(
						paid.json.payment_intent_id,
					);
					const attempt = intent!.latest_attempt!;
					const queued = await queue.getJob(attemptSendJobId(attempt.id));
					if (queued?.data.type !== "attempt_send")
						throw new Error("Missing prompt job");
					const job = queued.data.data;
					const dispatch = () =>
						handleAttemptSend(job, {
							context,
							adapter: context.adapter,
							internalAdapter: store,
							apiVersion: DEFAULT_VERSION,
						});
					if (stage === "issue") {
						const update =
							store.updatePaymentAttemptStatusIfCurrent.bind(store);
						const fault = vi
							.spyOn(store, "updatePaymentAttemptStatusIfCurrent")
							.mockImplementation(async (id, from, change) => {
								if (change.provider_reference)
									throw new Error("issue interrupted");
								return update(id, from, change);
							});
						try {
							await expect(dispatch()).rejects.toThrow("issue interrupted");
						} finally {
							fault.mockRestore();
						}
					} else if (stage === "query") {
						const fault = vi
							.spyOn(context.paymentRegistry, "callsFor")
							.mockImplementationOnce(() => {
								throw new Error("query interrupted");
							});
						try {
							await expect(dispatch()).rejects.toThrow("query interrupted");
						} finally {
							fault.mockRestore();
						}
					} else {
						const other = await createClock();
						const check = () =>
							handleAttemptCheck(
								{
									attempt_id: attempt.id,
									network: attempt.network,
									provider_reference: "wrong-clock",
								},
								{
									context,
									adapter: context.adapter,
									internalAdapter: store,
									apiVersion: DEFAULT_VERSION,
								},
							);
						await expect(
							runWithClock(
								fixedClock(other.id, new Date(JAN_1_2030 * 1000)),
								check,
							),
						).rejects.toThrow("clock");
						expect(
							(await store.findPaymentAttempt(attempt.id))?.provider_reference,
						).toBeNull();
						await expect(
							runWithClock(
								fixedClock(other.id, new Date(JAN_1_2030 * 1000)),
								dispatch,
							),
						).rejects.toThrow("clock");
					}
					expect(
						(await store.findTestClockById(clock.id))?.outcome_queue,
					).toHaveLength(stage === "query" ? 1 : 2);
					expect((await store.findPaymentAttempt(attempt.id))?.status).toBe(
						stage === "query" ? "PENDING" : "STARTED",
					);
					await dispatch();
					await dispatch();
					expect((await store.findInvoiceById(invoice.id))?.status).toBe(
						"PAID",
					);
					expect(
						(await store.findTestClockById(clock.id))?.outcome_queue,
					).toEqual([
						{ kind: "payment", network: "mpesa", outcome: "cancelled" },
					]);
					expect(
						(
							await database.pool.query(
								"select id from payment_receipts where payment_intent_id=$1",
								[stripPrefix(intent!.id)],
							)
						).rowCount,
					).toBe(1);
				} finally {
					await queue.resume();
				}
			},
			30000,
		);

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
