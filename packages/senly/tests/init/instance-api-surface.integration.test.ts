import { isApiError } from "@senly/errors";
import { daraja } from "@senly/provider/daraja";
import { simulator } from "@senly/provider/testing";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Currency, PaymentIntentStatus } from "@senly/shared";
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

import { createSenly } from "@/core/init";
import { attemptSendJobId } from "@/core/queue/queues/jobs";
import { handleAttemptSend } from "@/core/queue/workers/neutral-payment-jobs";
import { resetRedis } from "@/core/redis";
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
const describeIntegration = unavailable ? describe.skip : describe;

describeIntegration("instance in-process api surface", () => {
	const savedStudio = process.env.SENLY_STUDIO;
	const savedNodeEnv = process.env.NODE_ENV;

	let database: TestDatabase;
	let redis: TestRedis;
	let client: Redis;
	let senly: Payment<SenlyOptions>;

	beforeAll(async () => {
		process.env.SENLY_STUDIO = "1";
		process.env.NODE_ENV = "development";
		vi.stubEnv(
			"SENLY_SECRET",
			"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
		);

		database = await createTestDatabase();
		redis = await createTestRedis();
		client = new Redis({
			host: redis.host,
			port: redis.port,
			lazyConnect: true,
		});
		await client.connect();
		resetRedis();

		senly = createSenly<SenlyOptions>({
			appName: "instance-api-surface-test",
			baseURL: "http://127.0.0.1:0",
			testClocks: true,
			providers: { mobile: simulator(daraja()) },
			version: DEFAULT_VERSION,
			database: () => database.adapter,
			redis: ioRedisAdapter({ client }),
		});

		await senly.$context;
	}, 120_000);

	afterAll(async () => {
		await senly?.close();
		resetRedis();
		client?.disconnect();
		await redis?.teardown();
		await database?.teardown();

		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
		if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
		else process.env.NODE_ENV = savedNodeEnv;
	}, 120_000);

	beforeEach(async () => {
		await database.reset();
	});

	// STRUCTURAL: captures any rejected promise value for error assertions.
	const captureRejection = (thrown: unknown) => thrown;

	const createThroughApi = async (email: string) => {
		// SAFETY: customers.create returns the created customer resource with id, first_name and email.
		const created = (await senly.$api.customers.create({
			body: { email, first_name: "Ada" },
		})) as { id: string; first_name: string; email: string };
		expect(created).toMatchObject({ email, first_name: "Ada" });
		expect(created.id).toMatch(/^cus_/);
		return created;
	};

	it("drives POST /customers and PUT /customers/:id in process", async () => {
		const created = await createThroughApi("studio-writes@example.com");

		// SAFETY: customers.update returns the updated customer resource with id and first_name.
		const updated = (await senly.$api.customers.update({
			params: { id: created.id },
			body: { first_name: "Grace" },
		})) as { id: string; first_name: string };

		expect(updated).toMatchObject({ id: created.id, first_name: "Grace" });

		expect(
			await database.internalAdapter.findCustomerById(created.id),
		).toMatchObject({ id: created.id, first_name: "Grace" });
	}, 30_000);

	it("exposes the routed path on each callable", async () => {
		expect(senly.$api.customers.create.path).toBe("/customers");
		expect(senly.$api.customers.update.path).toBe("/customers/:id");
		expect(senly.$api.customers.delete.path).toBe("/customers/:id");
	});

	it("reaches a :id route through the flat surface", async () => {
		const created = await createThroughApi("flattened@example.com");
		const other = await createThroughApi("untouched@example.com");

		const updated = await senly.customers.update({
			id: created.id,
			first_name: "Hopper",
		});
		expect(updated).toMatchObject({ id: created.id, first_name: "Hopper" });

		expect(
			await database.internalAdapter.findCustomerById(created.id),
		).toMatchObject({ id: created.id, first_name: "Hopper" });
		expect(
			await database.internalAdapter.findCustomerById(other.id),
		).toMatchObject({ id: other.id, first_name: "Ada" });

		expect(await senly.customers.retrieve({ id: created.id })).toMatchObject({
			id: created.id,
		});
	}, 30_000);

	let seq = 0;
	const seedCheckout = async () => {
		seq += 1;
		const customer = await database.internalAdapter.createCustomer({
			email: `flat-${seq}@example.com`,
			first_name: "Ada",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
		const product = await senly.products.create({ name: `Course ${seq}` });
		const price = await senly.prices.create({
			product_id: product.id,
			unit_amount: 30_000,
			currency: "KES",
		});
		return {
			mode: "PAYMENT" as const,
			customer_id: customer.id,
			success_url: "/billing/success",
			cancel_url: "/billing/cancel",
			line_items: [{ price_id: price.id }],
		};
	};

	it("rejects a flat checkout session create without a key", async () => {
		const body = await seedCheckout();

		const error = await senly.checkout.sessions
			.create(body)
			.catch(captureRejection);

		expect(error).toMatchObject({
			errorCode: "IDEMPOTENCY_KEY_REQUIRED",
			statusCode: 400,
		});
	}, 30_000);

	it("replays a flat create when the caller supplies the same key", async () => {
		const body = await seedCheckout();
		const options = { idempotencyKey: `order-${seq}` };

		const first = await senly.checkout.sessions.create(body, options);
		const replay = await senly.checkout.sessions.create(body, options);

		expect(first.id).toMatch(/^cs_/);
		expect(replay.id).toBe(first.id);
	}, 30_000);

	it("rejects a flat payment intent create without a key", async () => {
		const { customer_id } = await seedCheckout();

		const error = await senly.paymentIntents
			.create({
				amount: 30_000,
				currency: "KES",
				phone_number: "+254700000001",
				customer_id,
			})
			.catch(captureRejection);

		expect(error).toMatchObject({
			errorCode: "IDEMPOTENCY_KEY_REQUIRED",
			statusCode: 400,
		});
	}, 30_000);

	it("creates a payment intent through the flat surface with a key", async () => {
		const { customer_id } = await seedCheckout();

		const intent = await senly.paymentIntents.create(
			{
				amount: 30_000,
				currency: "KES",
				phone_number: "+254700000001",
				customer_id,
			},
			{ idempotencyKey: `intent-${seq}` },
		);

		expect(intent.id).toMatch(/^pi_/);
		expect(intent.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
	}, 30_000);

	describe("refunds", () => {
		const seedSucceededIntent = async () => {
			seq += 1;
			const store = (await senly.$context).internalAdapter;
			const clock = await store.createTestClock({
				name: "Flat refund",
				frozen_time: new Date("2030-01-01T00:00:00Z"),
			});
			const phone = "+254700000002";
			const customer = await senly.customers.create({
				email: `refund-${seq}@example.com`,
				first_name: "Ada",
				phone_number: phone,
				test_clock_id: clock.id,
			});
			const method = await store.createPaymentMethod({
				customer_id: customer.id,
				provider: "mobile",
				payer: { type: "phone", value: phone },
			});
			const intent = await senly.paymentIntents.create(
				{ amount: 30_000, currency: Currency.KES, customer_id: customer.id },
				{ idempotencyKey: `intent-${seq}` },
			);
			await senly.paymentIntents.confirm(
				{ id: intent.id, payment_method: { id: method.id } },
				{ idempotencyKey: `confirm-${seq}` },
			);
			const context = await senly.$context;
			const row = await store.findPaymentIntentById(intent.id);
			const attempt = row?.latest_attempt;
			if (!attempt) throw new Error("Expected an issued payment attempt");
			const job = await context.internalQueues?.payment.getJob(
				attemptSendJobId(attempt.id),
			);
			if (job?.data.type !== "attempt_send")
				throw new Error("Missing prompt job");
			await handleAttemptSend(job.data.data, {
				context,
				adapter: context.adapter,
				internalAdapter: context.internalAdapter,
				apiVersion: DEFAULT_VERSION,
			});
			expect(await store.findPaymentIntentById(intent.id)).toMatchObject({
				status: PaymentIntentStatus.SUCCEEDED,
				amount_received: 30_000,
				currency: Currency.KES,
				test_clock_id: clock.id,
			});
			return intent;
		};

		it("rejects a flat refund create without a key and creates no refund", async () => {
			const intent = await seedSucceededIntent();
			const body = { payment_intent_id: intent.id, amount: 10_000 };

			const first = await senly.refunds.create(body).catch(captureRejection);
			const second = await senly.refunds.create(body).catch(captureRejection);

			for (const error of [first, second]) {
				expect(error).toMatchObject({
					errorCode: "IDEMPOTENCY_KEY_REQUIRED",
					statusCode: 400,
				});
			}
			// SAFETY: refunds.list returns a list envelope with a data array.
			const listed = (await senly.refunds.list({
				payment_intent_id: intent.id,
			})) as { data: unknown[] };
			expect(listed.data).toHaveLength(0);
		}, 30_000);

		it("refunds once when the same key is sent twice", async () => {
			const intent = await seedSucceededIntent();
			const body = { payment_intent_id: intent.id, amount: 10_000 };
			const options = { idempotencyKey: `refund-${seq}` };

			const first = await senly.refunds.create(body, options);
			const second = await senly.refunds.create(body, options);

			expect(first).toMatchObject({
				amount: 10_000,
				payment_intent_id: intent.id,
			});
			expect(second.id).toBe(first.id);
			// SAFETY: refunds.list returns a list envelope with a data array.
			const listed = (await senly.refunds.list({
				payment_intent_id: intent.id,
			})) as { data: unknown[] };
			expect(listed.data).toHaveLength(1);
		}, 30_000);
	});

	it("rejects a missing customer with an ApiError carrying the code and status", async () => {
		const error = await senly.customers
			.retrieve({ id: "cus_01923f3a-7c2e-7000-8000-0000000000ff" })
			.catch(captureRejection);

		expect(isApiError(error)).toBe(true);
		expect(error).toMatchObject({
			errorCode: "CUSTOMER_NOT_FOUND",
			statusCode: 404,
		});
	}, 30_000);

	it("rejects invalid input with a VALIDATION_ERROR ApiError naming the field", async () => {
		const error = await senly.customers
			.create({ email: "not-an-email", first_name: "Ada" })
			.catch(captureRejection);

		expect(isApiError(error)).toBe(true);
		expect(error).toMatchObject({
			errorCode: "VALIDATION_ERROR",
			statusCode: 400,
			context: { param: "email", location: "body" },
		});
	}, 30_000);
});
