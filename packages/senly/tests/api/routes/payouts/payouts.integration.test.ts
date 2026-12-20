import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import { Currency, PayoutStatus } from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import type * as z from "zod";

import { toCallError } from "@/core/api";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	cancelPayout,
	createPayout,
	listPayouts,
	processPayout,
	retrievePayout,
} from "@/core/api/routes/payouts/index";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type { LastAccountBalance } from "@/core/providers/daraja/last-account-balance";
import { recordLastAccountBalance } from "@/core/providers/daraja/last-account-balance";
import {
	payoutListResponseSchema,
	payoutResponseSchema,
} from "@/core/schemas/versions/2026-11-26/api/payout.schema";
import type {
	payoutCreateRequestSchema,
	payoutListRequestSchema,
} from "@/core/schemas/versions/2026-11-26/api/payout.schema";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { PaymentJobData } from "@/core/types/queues.interface";
import type { RateLimiters, RedisClient } from "@/core/types/redis";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import {
	createInactivePaymentRegistry,
	inactiveRefusal,
} from "@/test-support/inactive-payment-registry";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type PayoutBody = z.output<typeof payoutResponseSchema>;
type PayoutCreateBody = z.output<typeof payoutCreateRequestSchema>;

type PayoutOptions = NonNullable<SenlyOptions["payouts"]>;

const B2C_FLOAT_KEY = "provider:daraja:account_balance:b2c";

const memoryRedis = (): RedisClient => {
	const values = new Map<string, unknown>();
	return partialFake<RedisClient>({
		async get<T>(key: string): Promise<T | null> {
			// SAFETY: callers read back the exact type previously stored under key.
			return (values.get(key) ?? null) as T | null;
		},
		async set<T>(key: string, value: T) {
			values.set(key, value);
		},
	});
};

const expectApiError = async <T>(
	operation: () => Promise<T>,
): Promise<ApiError> => {
	try {
		await operation();
	} catch (error) {
		const cause = toCallError(error);
		expect(cause).toBeInstanceOf(ApiError);
		if (!(cause instanceof ApiError)) throw new Error("Expected ApiError");
		return cause;
	}
	throw new Error("Expected ApiError");
};

const sequentialId = (index: number) =>
	`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

describe.skipIf(skip !== null)("payout routes (real PostgreSQL)", () => {
	setDefaultTimeout(60_000);
	let kit: TestDatabase;
	let context: PaymentContext;
	let redis: RedisClient;
	const enqueuedJobs: Array<{
		name: string;
		data: PaymentJobData;
		opts?: { jobId?: string };
	}> = [];

	const configure = (payouts?: PayoutOptions) => {
		context.options = partialFake<PaymentContext["options"]>({
			version: "2026-11-26",
			redis,
			payouts,
		});
	};

	beforeAll(async () => {
		kit = await createTestDatabase();
		context = partialFake<PaymentContext & { requestId: string }>({
			options: { version: "2026-11-26" },
			version: "2026-11-26",
			appName: "test",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			adapter: kit.adapter,
			internalAdapter: kit.internalAdapter,
			paymentRegistry: createTestPaymentRegistry(),
			internalQueues: {
				payment: {
					add: async (name, data, opts) => {
						enqueuedJobs.push({ name, data, opts });
						return { id: name };
					},
				},
			},
			runtimeEvents: { emit: <T>(value: T) => value },
			requestId: "payouts-test",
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
		await kit?.teardown();
	});

	beforeEach(async () => {
		await kit.reset();
		enqueuedJobs.length = 0;
		redis = memoryRedis();
		configure();
		stubDarajaCollectEnv();
		vi.stubEnv("DARAJA_INITIATOR_NAME", "senly-initiator");
		vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "encrypted-credential");
		vi.stubEnv("DARAJA_INITIATOR_PASSWORD", "");
		vi.stubEnv("DARAJA_B2C_CONSUMER_KEY", "");
		vi.stubEnv("DARAJA_B2C_INITIATOR_NAME", "");
		vi.stubEnv("DARAJA_B2C_SECURITY_CREDENTIAL", "");
		vi.stubEnv("DARAJA_B2C_INITIATOR_PASSWORD", "");
		vi.stubEnv("DARAJA_B2C_SHORT_CODE", "");
	}, 60_000);

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	const create = async (
		body: Omit<PayoutCreateBody, "currency"> & { currency?: Currency },
		key: string | null = randomUUID(),
	): Promise<{ status: number; body: PayoutBody }> => {
		const response = await createPayout(rateLimiters)({
			body: { currency: Currency.KES, ...body },
			context,
			request: new Request("https://merchant.example.com", {
				method: "POST",
				headers: key === null ? {} : { "idempotency-key": key },
			}),
			asResponse: true,
		});
		return {
			status: response.status,
			body: payoutResponseSchema.parse(await response.json()),
		};
	};

	const process = async (payoutId: string): Promise<PayoutBody> => {
		const response = await processPayout(rateLimiters)({
			body: {},
			params: { id: payoutId },
			context,
			request: new Request("https://merchant.example.com", {
				method: "POST",
			}),
			asResponse: true,
		});
		return payoutResponseSchema.parse(await response.json());
	};

	const cancel = async (
		payoutId: string,
		body: { cancellation_reason?: string } = {},
	): Promise<PayoutBody> => {
		const response = await cancelPayout(rateLimiters)({
			body,
			params: { id: payoutId },
			context,
			request: new Request("https://merchant.example.com", {
				method: "POST",
			}),
			asResponse: true,
		});
		return payoutResponseSchema.parse(await response.json());
	};

	const retrieve = async (payoutId: string): Promise<PayoutBody> => {
		const response = await retrievePayout(rateLimiters)({
			params: { id: payoutId },
			context,
			request: new Request("https://merchant.example.com"),
			asResponse: true,
		});
		return payoutResponseSchema.parse(await response.json());
	};

	const list = async (
		query: Partial<z.output<typeof payoutListRequestSchema>> = {},
	) => {
		const response = await listPayouts(rateLimiters)({
			query: { limit: 10, ...query },
			context,
			request: new Request("https://merchant.example.com"),
			asResponse: true,
		});
		return payoutListResponseSchema.parse(await response.json());
	};

	let customerSeq = 0;
	const seedCustomer = async (
		options: { phone?: string | null; testClockId?: string } = {},
	) => {
		customerSeq += 1;
		const phone =
			options.phone === undefined
				? `0711${String(customerSeq).padStart(6, "0")}`
				: options.phone;
		const customer: Parameters<InternalAdapter["createCustomer"]>[0] = {
			email: `payout-${customerSeq}-${randomUUID()}@example.com`,
			first_name: "Akinyi",
		};
		if (phone !== null) customer.phone_number = phone;
		if (options.testClockId) customer.test_clock_id = options.testClockId;
		return kit.internalAdapter.createCustomer(customer);
	};

	const insertPayout = async (args: {
		customerId: string;
		amount: number;
		status: PayoutStatus;
		createdAt?: Date;
		id?: string;
	}): Promise<string> => {
		const id = args.id ?? randomUUID();
		const at = args.status === PayoutStatus.SUCCEEDED ? new Date() : null;
		await kit.pool.query(
			`insert into payouts
				   (currency, id, customer_id, amount, status, recipient_identifier, provider, originator_conversation_id,
				    succeeded_at, failed_at, canceled_at, created_at, updated_at)
				 values ('KES', $1, $2, $3, $4, '254700000001', 'DARAJA', $5, $6, $7, $8, $9, $9)`,
			[
				id,
				stripPrefix(args.customerId),
				args.amount,
				args.status,
				randomUUID(),
				at,
				args.status === PayoutStatus.FAILED ? new Date() : null,
				args.status === PayoutStatus.CANCELED ? new Date() : null,
				args.createdAt ?? new Date(),
			],
		);
		return addPrefix("payouts", id);
	};

	const setStatus = async (payoutId: string, status: PayoutStatus) => {
		await kit.pool.query(
			`update payouts set status = $2::payout_status,
				   succeeded_at = case when $2::payout_status = 'SUCCEEDED' then now() else succeeded_at end,
				   failed_at = case when $2::payout_status = 'FAILED' then now() else failed_at end
				 where id = $1`,
			[stripPrefix(payoutId), status],
		);
	};

	const payoutRows = async () => {
		const { rows } = await kit.pool.query<{ count: string }>(
			"select count(*)::text as count from payouts",
		);
		return Number(rows[0]?.count ?? 0);
	};

	const eventTypes = async (type: string, payoutId?: string) => {
		const { rows } = await kit.pool.query<{ type: string }>(
			payoutId
				? "select type from events where type = $1 and object_id = $2"
				: "select type from events where type = $1",
			payoutId ? [type, stripPrefix(payoutId)] : [type],
		);
		return rows.map((row) => row.type);
	};

	const auditActions = async (payoutId: string) => {
		const { rows } = await kit.pool.query<{ action: string }>(
			"select action from audit_logs where object_type = 'payout' and object_id like $1 order by created_at",
			[`%${stripPrefix(payoutId)}`],
		);
		return rows.map((row) => row.action);
	};

	const payoutStatus = async (payoutId: string) =>
		(await kit.internalAdapter.findPayoutById(payoutId))?.status;

	const initiationJobs = () =>
		enqueuedJobs.flatMap((job) =>
			job.data.type === "payout_send" ? [{ ...job, data: job.data }] : [],
		);

	const recordFloat = (available: number) =>
		recordLastAccountBalance(redis, "b2c", {
			accounts: [{ name: "Utility Account", currency: "KES", available }],
		});

	describe("POST /payouts", () => {
		test("creates a PENDING payout with the normalised phone of the stored customer and a committed originator conversation id", async () => {
			const customer = await seedCustomer({ phone: "0700000001" });

			const created = await create({
				customer_id: customer.id,
				amount: 15_000,
				description: "Weekly pay",
			});

			expect(created.status).toBe(201);
			expect(created.body).toMatchObject({
				object: "payout",
				customer_id: customer.id,
				amount: 15_000,
				currency: "KES",
				status: "PENDING",
				provider: "DARAJA",
				phone_number: "254700000001",
				description: "Weekly pay",
				test_clock_id: null,
			});
			expect(created.body.originator_conversation_id).toMatch(
				/^[0-9a-f-]{36}$/,
			);
			const stored = await kit.internalAdapter.findPayoutById(created.body.id);
			expect(stored?.originator_conversation_id).toBe(
				created.body.originator_conversation_id,
			);
			expect(stored?.idempotency_key).toBeTruthy();
		});

		test("records one payout.created event and one CREATE audit row", async () => {
			const customer = await seedCustomer();

			const created = await create({
				customer_id: customer.id,
				amount: 10_000,
			});

			expect(await eventTypes("payout.created", created.body.id)).toEqual([
				"payout.created",
			]);
			expect(await auditActions(created.body.id)).toEqual(["CREATE"]);
		});

		test("queues no initiation job at creation", async () => {
			const customer = await seedCustomer();

			await create({ customer_id: customer.id, amount: 10_000 });

			expect(enqueuedJobs).toEqual([]);
		});

		test("replaying the same key and body returns the same payout without a second row or event", async () => {
			const customer = await seedCustomer();
			const key = randomUUID();
			const body = { customer_id: customer.id, amount: 10_000 };

			const first = await create(body, key);
			const replay = await create(body, key);

			expect(replay.status).toBe(201);
			expect(replay.body.id).toBe(first.body.id);
			expect(replay.body.originator_conversation_id).toBe(
				first.body.originator_conversation_id,
			);
			expect(await payoutRows()).toBe(1);
			expect(await eventTypes("payout.created")).toHaveLength(1);
		});

		test("reusing a key with a different amount fails with IDEMPOTENCY_KEY_REUSE and creates nothing", async () => {
			const customer = await seedCustomer();
			const key = randomUUID();
			await create({ customer_id: customer.id, amount: 10_000 }, key);

			const error = await expectApiError(() =>
				create({ customer_id: customer.id, amount: 20_000 }, key),
			);

			expect(error.errorCode).toBe("IDEMPOTENCY_KEY_REUSE");
			expect(Number(error.statusCode)).toBe(422);
			expect(await payoutRows()).toBe(1);
		});

		test("reusing a key for a different customer fails with IDEMPOTENCY_KEY_REUSE and creates no second payout", async () => {
			const first = await seedCustomer();
			const second = await seedCustomer();
			const key = randomUUID();
			await create({ customer_id: first.id, amount: 10_000 }, key);

			const error = await expectApiError(() =>
				create({ customer_id: second.id, amount: 10_000 }, key),
			);

			expect(error.errorCode).toBe("IDEMPOTENCY_KEY_REUSE");
			expect(Number(error.statusCode)).toBe(422);
			expect(await payoutRows()).toBe(1);
		});

		test("requires an Idempotency-Key header", async () => {
			const customer = await seedCustomer();

			const error = await expectApiError(() =>
				create({ customer_id: customer.id, amount: 10_000 }, null),
			);

			expect(error.errorCode).toBe("IDEMPOTENCY_KEY_REQUIRED");
			expect(Number(error.statusCode)).toBe(400);
			expect(await payoutRows()).toBe(0);
		});

		test("binds payout creation and replay to the approved recipient", async () => {
			const customer = await seedCustomer({ phone: "0711111000" });
			const key = randomUUID();
			const body = {
				customer_id: customer.id,
				amount: 10_000,
				expected_phone_number: "0711111000",
			};
			await kit.internalAdapter.updateCustomer(customer.id, {
				phone_number: "0711111001",
			});
			const error = await expectApiError(() => create(body, key));
			expect(error.errorCode).toBe("PAYOUT_RECIPIENT_CHANGED");
			expect(Number(error.statusCode)).toBe(409);
			expect(await payoutRows()).toBe(0);
			const updated = { ...body, expected_phone_number: "0711111001" };
			const first = await create(updated, key);
			expect(first.body.phone_number).toBe("254711111001");
			expect((await create(updated, key)).body.id).toBe(first.body.id);
			expect((await expectApiError(() => create(body, key))).errorCode).toBe(
				"IDEMPOTENCY_KEY_REUSE",
			);
			expect(await payoutRows()).toBe(1);
		});
		test("refuses a customer without a phone number", async () => {
			const customer = await seedCustomer({ phone: null });

			const error = await expectApiError(() =>
				create({ customer_id: customer.id, amount: 10_000 }),
			);

			expect(error.errorCode).toBe("PAYOUT_RECIPIENT_MISSING");
			expect(Number(error.statusCode)).toBe(400);
			expect(await payoutRows()).toBe(0);
		});

		test("returns 404 CUSTOMER_NOT_FOUND for an unknown customer", async () => {
			const error = await expectApiError(() =>
				create({
					customer_id: addPrefix("customers", randomUUID()),
					amount: 10_000,
				}),
			);

			expect(error.errorCode).toBe("CUSTOMER_NOT_FOUND");
			expect(Number(error.statusCode)).toBe(404);
		});

		test("refuses an amount that is not a whole number of shillings", async () => {
			const customer = await seedCustomer();

			const error = await expectApiError(() =>
				create({ customer_id: customer.id, amount: 10_050 }),
			);

			expect(error.errorCode).toBe("PAYOUT_AMOUNT_OFF_STEP");
			expect(Number(error.statusCode)).toBe(400);
			expect(await payoutRows()).toBe(0);
		});

		test.each([0, -10_000, 100.5])(
			"rejects the amount %s as a validation error",
			async (amount) => {
				const customer = await seedCustomer();

				const error = await expectApiError(() =>
					create({ customer_id: customer.id, amount }),
				);

				expect(error.errorCode).toBe("VALIDATION_ERROR");
				expect(Number(error.statusCode)).toBe(400);
				expect(await payoutRows()).toBe(0);
			},
		);

		test("rejects a malformed customer id and a missing amount", async () => {
			const customer = await seedCustomer();

			const badCustomer = await expectApiError(() =>
				create({ customer_id: "not-a-customer", amount: 10_000 }),
			);
			const noAmount = await expectApiError(() =>
				// SAFETY: createPayout validates its body; this call leaves out amount on purpose.
				(createPayout(rateLimiters) as DirectEndpoint)({
					body: { customer_id: customer.id },
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
						headers: { "idempotency-key": randomUUID() },
					}),
					asResponse: true,
				}),
			);

			expect(badCustomer.errorCode).toBe("VALIDATION_ERROR");
			expect(noAmount.errorCode).toBe("VALIDATION_ERROR");
		});

		test("maxAmount refuses a larger payout and accepts one equal to the limit", async () => {
			configure({ maxAmount: [{ amount: 50_000, currency: Currency.KES }] });
			const customer = await seedCustomer();

			const above = await expectApiError(() =>
				create({ customer_id: customer.id, amount: 50_100 }),
			);
			const equal = await create({
				customer_id: customer.id,
				amount: 50_000,
			});

			expect(above.errorCode).toBe("PAYOUT_AMOUNT_ABOVE_LIMIT");
			expect(Number(above.statusCode)).toBe(400);
			expect(equal.status).toBe(201);
			expect(await payoutRows()).toBe(1);
		});

		describe("dailyLimit", () => {
			const seedCommitted = async (customerId: string) => {
				const hoursAgo = (hours: number) =>
					new Date(Date.now() - hours * 60 * 60_000);
				await insertPayout({
					customerId,
					amount: 2_000,
					status: PayoutStatus.PENDING,
					createdAt: hoursAgo(1),
				});
				await insertPayout({
					customerId,
					amount: 1_000,
					status: PayoutStatus.PROCESSING,
					createdAt: hoursAgo(2),
				});
				await insertPayout({
					customerId,
					amount: 1_000,
					status: PayoutStatus.SUCCEEDED,
					createdAt: hoursAgo(23),
				});
				await insertPayout({
					customerId,
					amount: 9_000,
					status: PayoutStatus.FAILED,
					createdAt: hoursAgo(1),
				});
				await insertPayout({
					customerId,
					amount: 9_000,
					status: PayoutStatus.CANCELED,
					createdAt: hoursAgo(1),
				});
				await insertPayout({
					customerId,
					amount: 9_000,
					status: PayoutStatus.SUCCEEDED,
					createdAt: hoursAgo(25),
				});
			};

			test("counts pending, processing and succeeded payouts of the last 24 hours and lets a payout that reaches the limit exactly through", async () => {
				configure({ dailyLimit: [{ amount: 5_000, currency: Currency.KES }] });
				const customer = await seedCustomer();
				await seedCommitted(customer.id);

				const atLimit = await create({
					customer_id: customer.id,
					amount: 1_000,
				});

				expect(atLimit.status).toBe(201);
			});

			test("refuses a payout that would pass the limit and creates nothing", async () => {
				configure({ dailyLimit: [{ amount: 5_000, currency: Currency.KES }] });
				const customer = await seedCustomer();
				await seedCommitted(customer.id);
				await create({ customer_id: customer.id, amount: 1_000 });

				const error = await expectApiError(() =>
					create({ customer_id: customer.id, amount: 100 }),
				);

				expect(error.errorCode).toBe("PAYOUT_DAILY_LIMIT_EXCEEDED");
				expect(Number(error.statusCode)).toBe(409);
				expect(await payoutRows()).toBe(7);
			});

			test("counts payouts of every customer, not only the requested one", async () => {
				configure({ dailyLimit: [{ amount: 5_000, currency: Currency.KES }] });
				const other = await seedCustomer();
				const customer = await seedCustomer();
				await insertPayout({
					customerId: other.id,
					amount: 5_000,
					status: PayoutStatus.SUCCEEDED,
				});

				const error = await expectApiError(() =>
					create({ customer_id: customer.id, amount: 100 }),
				);

				expect(error.errorCode).toBe("PAYOUT_DAILY_LIMIT_EXCEEDED");
			});
		});

		describe("authorize", () => {
			test("refuses with PAYOUT_NOT_AUTHORIZED 403 and creates no row, event or audit row", async () => {
				const authorize = vi.fn(async () => false);
				configure({ authorize });
				const customer = await seedCustomer();

				const error = await expectApiError(() =>
					create({ customer_id: customer.id, amount: 10_000 }),
				);

				expect(error.errorCode).toBe("PAYOUT_NOT_AUTHORIZED");
				expect(Number(error.statusCode)).toBe(403);
				expect(await payoutRows()).toBe(0);
				expect(await eventTypes("payout.created")).toEqual([]);
			});

			test("receives the action, customer id, amount and the api actor", async () => {
				const authorize = vi.fn(async () => true);
				configure({ authorize });
				const customer = await seedCustomer();

				await create({ customer_id: customer.id, amount: 12_300 });

				expect(authorize).toHaveBeenCalledTimes(1);
				expect(authorize).toHaveBeenCalledWith({
					action: "create",
					customerId: customer.id,
					amount: { amount: 12_300, currency: Currency.KES },
					actor: { type: "api", id: null },
				});
			});

			test("is not consulted when the amount is invalid", async () => {
				const authorize = vi.fn(async () => true);
				configure({ authorize });
				const customer = await seedCustomer();

				await expectApiError(() =>
					create({ customer_id: customer.id, amount: 10_050 }),
				);

				expect(authorize).not.toHaveBeenCalled();
			});
		});
	});

	describe("POST /payouts/:id/process", () => {
		const pending = async (amount = 10_000) => {
			const customer = await seedCustomer();
			const created = await create({ customer_id: customer.id, amount });
			return { customer, payout: created.body };
		};

		test("answers the operator PAYMENT_METHOD_INACTIVE while M-PESA is inactive and leaves the payout PENDING with no job", async () => {
			const { payout } = await pending();

			const refusal = await inactiveRefusal(() =>
				processPayout(rateLimiters)({
					body: {},
					params: { id: payout.id },
					context: {
						...context,
						paymentRegistry: createInactivePaymentRegistry(),
					},
					request: new Request("https://merchant.example.com", {
						method: "POST",
					}),
				}),
			);

			expect(refusal).toEqual({
				status: 400,
				code: "PAYMENT_METHOD_INACTIVE",
				audience: "operator",
			});
			expect(await payoutStatus(payout.id)).toBe(PayoutStatus.PENDING);
			expect(initiationJobs()).toHaveLength(0);
		});

		test("moves a PENDING payout to PROCESSING with one event and one initiation job", async () => {
			const { payout } = await pending();

			const processed = await process(payout.id);

			expect(processed.status).toBe("PROCESSING");
			expect(await payoutStatus(payout.id)).toBe(PayoutStatus.PROCESSING);
			expect(await eventTypes("payout.processing", payout.id)).toEqual([
				"payout.processing",
			]);
			expect(initiationJobs()).toHaveLength(1);
			expect(initiationJobs()[0]?.data.data).toMatchObject({
				payout_id: payout.id,
			});
			expect(initiationJobs()[0]?.opts?.jobId).toBe(`payout-send-${payout.id}`);
			expect(await auditActions(payout.id)).toEqual(["CREATE", "UPDATE"]);
		});

		test("two parallel calls start the payout once: one succeeds, one gets PAYOUT_ALREADY_PROCESSING, one job exists", async () => {
			const { payout } = await pending();

			const settled = await Promise.allSettled([
				process(payout.id),
				process(payout.id),
			]);

			const fulfilled = settled.filter((entry) => entry.status === "fulfilled");
			const rejected = settled.flatMap((entry) =>
				entry.status === "rejected" ? [toCallError(entry.reason)] : [],
			);
			expect(fulfilled).toHaveLength(1);
			expect(rejected).toHaveLength(1);
			const [failure] = rejected;
			if (!(failure instanceof ApiError)) throw new Error("Expected ApiError");
			expect(failure.errorCode).toBe("PAYOUT_ALREADY_PROCESSING");
			expect(Number(failure.statusCode)).toBe(409);
			expect(initiationJobs()).toHaveLength(1);
			expect(await eventTypes("payout.processing")).toHaveLength(1);
		});

		test("a second call after the first returns PAYOUT_ALREADY_PROCESSING without a second job", async () => {
			const { payout } = await pending();
			await process(payout.id);

			const error = await expectApiError(() => process(payout.id));

			expect(error.errorCode).toBe("PAYOUT_ALREADY_PROCESSING");
			expect(initiationJobs()).toHaveLength(1);
		});

		test.each([
			[PayoutStatus.SUCCEEDED, "PAYOUT_ALREADY_SUCCEEDED"],
			[PayoutStatus.FAILED, "PAYOUT_ALREADY_FAILED"],
			[PayoutStatus.CANCELED, "PAYOUT_ALREADY_CANCELED"],
		])(
			"refuses a %s payout with %s and queues nothing",
			async (status, code) => {
				const customer = await seedCustomer();
				const id = await insertPayout({
					customerId: customer.id,
					amount: 10_000,
					status,
				});

				const error = await expectApiError(() => process(id));

				expect(error.errorCode).toBe(code);
				expect(Number(error.statusCode)).toBe(400);
				expect(await payoutStatus(id)).toBe(status);
				expect(enqueuedJobs).toEqual([]);
			},
		);

		test("returns 404 PAYOUT_NOT_FOUND for an unknown payout and a validation error for a malformed id", async () => {
			const missing = await expectApiError(() =>
				process(addPrefix("payouts", randomUUID())),
			);
			const malformed = await expectApiError(() => process("po_nope"));

			expect(missing.errorCode).toBe("PAYOUT_NOT_FOUND");
			expect(Number(missing.statusCode)).toBe(404);
			expect(malformed.errorCode).toBe("VALIDATION_ERROR");
		});

		test("is refused with PAYMENT_CAPABILITY_UNSUPPORTED when no B2C initiator exists", async () => {
			const { payout } = await pending();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "");

			const error = await expectApiError(() => process(payout.id));

			expect(error.errorCode).toBe("PAYMENT_CAPABILITY_UNSUPPORTED");
			expect(Number(error.statusCode)).toBe(409);
			expect(await payoutStatus(payout.id)).toBe(PayoutStatus.PENDING);
			expect(enqueuedJobs).toEqual([]);
		});

		test("is refused when the initiator name is set without a credential", async () => {
			const { payout } = await pending();
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "");

			const error = await expectApiError(() => process(payout.id));

			expect(error.errorCode).toBe("PAYMENT_CAPABILITY_UNSUPPORTED");
		});

		test("is refused with PAYOUT_PROVIDER_BALANCE_INSUFFICIENT when the last B2C float is below the amount", async () => {
			const { payout } = await pending(10_000);
			await recordFloat(9_900);

			const error = await expectApiError(() => process(payout.id));

			expect(error.errorCode).toBe("PAYOUT_PROVIDER_BALANCE_INSUFFICIENT");
			expect(Number(error.statusCode)).toBe(409);
			expect(await payoutStatus(payout.id)).toBe(PayoutStatus.PENDING);
			expect(enqueuedJobs).toEqual([]);
			expect(await eventTypes("payout.processing")).toEqual([]);
		});

		test("passes when the last B2C float equals the amount", async () => {
			const { payout } = await pending(10_000);
			await recordFloat(10_000);

			expect((await process(payout.id)).status).toBe("PROCESSING");
		});

		test("passes when no balance was ever read", async () => {
			const { payout } = await pending(10_000);

			expect((await process(payout.id)).status).toBe("PROCESSING");
		});

		test("passes on a float older than 15 minutes even when it is below the amount", async () => {
			const { payout } = await pending(10_000);
			const stale: LastAccountBalance = {
				app: "b2c",
				recorded_at: Date.now() - 16 * 60_000,
				accounts: [
					{ name: "Utility Account", currency: "KES", available: 100 },
				],
			};
			await redis.set(B2C_FLOAT_KEY, stale);

			expect((await process(payout.id)).status).toBe("PROCESSING");
		});

		test("ignores a low float on an account other than the Utility Account", async () => {
			const { payout } = await pending(10_000);
			await recordLastAccountBalance(redis, "b2c", {
				accounts: [
					{ name: "Working Account", currency: "KES", available: 100 },
				],
			});

			expect((await process(payout.id)).status).toBe("PROCESSING");
		});

		test("authorize({action: process}) returning false answers 403 and leaves the payout PENDING", async () => {
			const { payout } = await pending(10_000);
			const authorize = vi.fn(
				async (request: { action: string }) => request.action !== "process",
			);
			configure({ authorize });

			const error = await expectApiError(() => process(payout.id));

			expect(error.errorCode).toBe("PAYOUT_NOT_AUTHORIZED");
			expect(Number(error.statusCode)).toBe(403);
			expect(await payoutStatus(payout.id)).toBe(PayoutStatus.PENDING);
			expect(enqueuedJobs).toEqual([]);
			expect(await eventTypes("payout.processing")).toEqual([]);
		});

		test("authorize receives the payout id, customer id and amount", async () => {
			const { customer, payout } = await pending(10_000);
			const authorize = vi.fn(async () => true);
			configure({ authorize });

			await process(payout.id);

			expect(authorize).toHaveBeenCalledWith({
				action: "process",
				customerId: customer.id,
				amount: { amount: 10_000, currency: Currency.KES },
				payoutId: payout.id,
				actor: { type: "api", id: null },
			});
		});

		test("a payout on a test clock skips the initiator and float checks", async () => {
			const clock = await kit.internalAdapter.createTestClock({
				name: "payout clock",
				frozen_time: new Date("2030-01-01T00:00:00Z"),
			});
			const customer = await seedCustomer({ testClockId: clock.id });
			const created = await create({
				customer_id: customer.id,
				amount: 10_000,
			});
			vi.stubEnv("DARAJA_INITIATOR_NAME", "");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "");
			await recordFloat(100);

			const processed = await process(created.body.id);

			expect(created.body.test_clock_id).toBe(clock.id);
			expect(processed.status).toBe("PROCESSING");
			expect(initiationJobs()).toHaveLength(1);
		});
	});

	describe("POST /payouts/:id/cancel", () => {
		const pending = async () => {
			const customer = await seedCustomer();
			const created = await create({
				customer_id: customer.id,
				amount: 10_000,
			});
			return created.body;
		};

		test("cancels a PENDING payout, stores the reason and records one event and one CANCEL audit row", async () => {
			const payout = await pending();

			const canceled = await cancel(payout.id, {
				cancellation_reason: "Duplicate request",
			});

			expect(canceled.status).toBe("CANCELED");
			expect(canceled.canceled_at).toEqual(expect.any(Number));
			expect(canceled.provider_metadata).toMatchObject({
				cancellation_reason: "Duplicate request",
			});
			expect(await payoutStatus(payout.id)).toBe(PayoutStatus.CANCELED);
			expect(await eventTypes("payout.canceled", payout.id)).toEqual([
				"payout.canceled",
			]);
			expect(await auditActions(payout.id)).toEqual(["CREATE", "CANCEL"]);
		});

		test("cancels without a reason and leaves provider_metadata free of one", async () => {
			const payout = await pending();

			const canceled = await cancel(payout.id);

			expect(canceled.status).toBe("CANCELED");
			expect(canceled.provider_metadata ?? {}).not.toHaveProperty(
				"cancellation_reason",
			);
		});

		test("cancels a FAILED payout", async () => {
			const payout = await pending();
			await setStatus(payout.id, PayoutStatus.PROCESSING);
			await setStatus(payout.id, PayoutStatus.FAILED);

			const canceled = await cancel(payout.id, {
				cancellation_reason: "Give up",
			});

			expect(canceled.status).toBe("CANCELED");
			expect(canceled.canceled_at).not.toBeNull();
		});

		test("refuses a PROCESSING payout with PAYOUT_ALREADY_PROCESSING 409", async () => {
			const payout = await pending();
			await process(payout.id);

			const error = await expectApiError(() => cancel(payout.id));

			expect(error.errorCode).toBe("PAYOUT_ALREADY_PROCESSING");
			expect(Number(error.statusCode)).toBe(409);
			expect(await payoutStatus(payout.id)).toBe(PayoutStatus.PROCESSING);
			expect(await eventTypes("payout.canceled")).toEqual([]);
		});

		test("refuses a SUCCEEDED payout with PAYOUT_ALREADY_SUCCEEDED", async () => {
			const payout = await pending();
			await setStatus(payout.id, PayoutStatus.SUCCEEDED);

			const error = await expectApiError(() => cancel(payout.id));

			expect(error.errorCode).toBe("PAYOUT_ALREADY_SUCCEEDED");
			expect(Number(error.statusCode)).toBe(400);
			expect(await payoutStatus(payout.id)).toBe(PayoutStatus.SUCCEEDED);
		});

		test("a repeated cancel is refused with PAYOUT_ALREADY_CANCELED and records no second event", async () => {
			const payout = await pending();
			await cancel(payout.id);

			const error = await expectApiError(() => cancel(payout.id));

			expect(error.errorCode).toBe("PAYOUT_ALREADY_CANCELED");
			expect(await eventTypes("payout.canceled")).toHaveLength(1);
		});

		test("a canceled payout can no longer be processed", async () => {
			const payout = await pending();
			await cancel(payout.id);

			const error = await expectApiError(() => process(payout.id));

			expect(error.errorCode).toBe("PAYOUT_ALREADY_CANCELED");
			expect(enqueuedJobs).toEqual([]);
		});

		test("returns 404 PAYOUT_NOT_FOUND for an unknown payout", async () => {
			const error = await expectApiError(() =>
				cancel(addPrefix("payouts", randomUUID())),
			);

			expect(error.errorCode).toBe("PAYOUT_NOT_FOUND");
			expect(Number(error.statusCode)).toBe(404);
		});

		test("authorize({action: cancel}) returning false answers 403 and leaves the payout PENDING", async () => {
			const payout = await pending();
			const authorize = vi.fn(
				async (request: { action: string }) => request.action !== "cancel",
			);
			configure({ authorize });

			const error = await expectApiError(() => cancel(payout.id));

			expect(error.errorCode).toBe("PAYOUT_NOT_AUTHORIZED");
			expect(Number(error.statusCode)).toBe(403);
			expect(await payoutStatus(payout.id)).toBe(PayoutStatus.PENDING);
			expect(await eventTypes("payout.canceled")).toEqual([]);
		});
	});

	describe("GET /payouts/:id", () => {
		test("returns the stored payout", async () => {
			const customer = await seedCustomer();
			const created = await create({
				customer_id: customer.id,
				amount: 10_000,
			});

			const found = await retrieve(created.body.id);

			expect(found).toMatchObject({
				id: created.body.id,
				object: "payout",
				amount: 10_000,
				status: "PENDING",
				originator_conversation_id: created.body.originator_conversation_id,
			});
		});

		test("returns 404 PAYOUT_NOT_FOUND for an unknown id", async () => {
			const error = await expectApiError(() =>
				retrieve(addPrefix("payouts", randomUUID())),
			);

			expect(error.errorCode).toBe("PAYOUT_NOT_FOUND");
			expect(Number(error.statusCode)).toBe(404);
		});

		test("rejects a malformed id with a validation error", async () => {
			const error = await expectApiError(() => retrieve("payout-1"));

			expect(error.errorCode).toBe("VALIDATION_ERROR");
			expect(Number(error.statusCode)).toBe(400);
		});
	});

	describe("GET /payouts", () => {
		const ids = [1, 2, 3, 4, 5].map((index) =>
			addPrefix("payouts", sequentialId(index)),
		);

		const seedFive = async () => {
			const customer = await seedCustomer();
			const other = await seedCustomer();
			const statuses = [
				PayoutStatus.PENDING,
				PayoutStatus.FAILED,
				PayoutStatus.PENDING,
				PayoutStatus.SUCCEEDED,
				PayoutStatus.PENDING,
			];
			for (const [offset, status] of statuses.entries()) {
				await insertPayout({
					id: sequentialId(offset + 1),
					customerId: offset === 2 ? other.id : customer.id,
					amount: 10_000,
					status,
					createdAt: new Date(Date.UTC(2026, 0, offset + 1)),
				});
			}
			return { customer, other };
		};

		test("returns newest first with has_more and follows starting_after", async () => {
			await seedFive();

			const first = await list({ limit: 2 });
			const second = await list({
				limit: 2,
				starting_after: first.data.at(-1)?.id,
			});
			const third = await list({
				limit: 2,
				starting_after: second.data.at(-1)?.id,
			});

			expect(first.object).toBe("list");
			expect(first.data.map((payout) => payout.id)).toEqual([ids[4], ids[3]]);
			expect(first.has_more).toBe(true);
			expect(second.data.map((payout) => payout.id)).toEqual([ids[2], ids[1]]);
			expect(second.has_more).toBe(true);
			expect(third.data.map((payout) => payout.id)).toEqual([ids[0]]);
			expect(third.has_more).toBe(false);
		});

		test("follows ending_before back towards the newest payout", async () => {
			await seedFive();

			const page = await list({ limit: 2, ending_before: ids[1] });
			const last = await list({ limit: 2, ending_before: ids[2] });

			expect(page.data.map((payout) => payout.id)).toEqual([ids[3], ids[2]]);
			expect(page.has_more).toBe(true);
			expect(last.data.map((payout) => payout.id)).toEqual([ids[4], ids[3]]);
			expect(last.has_more).toBe(false);
		});

		test("filters by customer_id", async () => {
			const { other } = await seedFive();

			const result = await list({ customer_id: other.id });

			expect(result.data.map((payout) => payout.id)).toEqual([ids[2]]);
		});

		test("filters by status", async () => {
			await seedFive();

			const pending = await list({ status: PayoutStatus.PENDING });
			const failed = await list({ status: PayoutStatus.FAILED });

			expect(pending.data.map((payout) => payout.id)).toEqual([
				ids[4],
				ids[2],
				ids[0],
			]);
			expect(failed.data.map((payout) => payout.id)).toEqual([ids[1]]);
		});

		test("filters by created[gte], created[lt], created[gt] and created[lte] in unix seconds", async () => {
			await seedFive();
			const day = (offset: number) => Date.UTC(2026, 0, offset) / 1000;

			const between = await list({
				"created[gte]": day(2),
				"created[lt]": day(4),
			});
			const after = await list({ "created[gt]": day(4) });
			const upTo = await list({ "created[lte]": day(2) });

			expect(between.data.map((payout) => payout.id)).toEqual([ids[2], ids[1]]);
			expect(after.data.map((payout) => payout.id)).toEqual([ids[4]]);
			expect(upTo.data.map((payout) => payout.id)).toEqual([ids[1], ids[0]]);
		});

		test("combines status and customer filters", async () => {
			const { customer } = await seedFive();

			const result = await list({
				customer_id: customer.id,
				status: PayoutStatus.PENDING,
			});

			expect(result.data.map((payout) => payout.id)).toEqual([ids[4], ids[0]]);
		});

		test("returns an empty list when nothing matches", async () => {
			const result = await list({});

			expect(result).toMatchObject({
				object: "list",
				data: [],
				has_more: false,
			});
		});

		test("rejects an unknown cursor with INVALID_CURSOR", async () => {
			await seedFive();

			const error = await expectApiError(() =>
				list({ starting_after: addPrefix("payouts", randomUUID()) }),
			);

			expect(error.errorCode).toBe("INVALID_CURSOR");
			expect(Number(error.statusCode)).toBe(400);
		});

		test("rejects starting_after together with ending_before and a bad status", async () => {
			const both = await expectApiError(() =>
				list({ starting_after: ids[0], ending_before: ids[1] }),
			);
			const badStatus = await expectApiError(() =>
				// SAFETY: listPayouts validates its query; this call sends an unknown status on purpose.
				(listPayouts(rateLimiters) as DirectEndpoint)({
					query: { status: "PAID" },
					context,
					request: new Request("https://merchant.example.com"),
					asResponse: true,
				}),
			);

			expect(both.errorCode).toBe("VALIDATION_ERROR");
			expect(badStatus.errorCode).toBe("VALIDATION_ERROR");
		});
	});
});
