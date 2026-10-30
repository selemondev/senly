// senly.$api takes raw `{ body, query, params }`; the flattened senly.customers.* surface takes one object and splits path params out of it.
// Real Postgres and Redis, because only a committed write proves the call ran the router's handler.
import { isApiError } from "@senly/errors";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Currency, PaymentIntentStatus, PaymentProviders } from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createSenly } from "@/core/init";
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
		// The boot gate and environment validator read process.env live, so set it before createSenly.
		process.env.SENLY_STUDIO = "1";
		process.env.NODE_ENV = "development";

		database = await createTestDatabase();
		redis = await createTestRedis();
		client = new Redis({
			host: redis.host,
			port: redis.port,
			lazyConnect: true,
		});
		await client.connect();
		// init() installs a module-level Redis singleton, so reset it for a clean boot in any order.
		resetRedis();

		senly = createSenly<SenlyOptions>({
			appName: "instance-api-surface-test",
			baseURL: "http://127.0.0.1:0",
			secret: "instance-api-surface-secret",
			version: DEFAULT_VERSION,
			database: () => database.adapter,
			redis: ioRedisAdapter({ client }),
		});

		// Fail here if the instance never boots, not inside a route call where it reads as a route bug.
		await senly.$context;
		// Two containers plus a full instance boot exceed vitest's 10s hook default.
	}, 120_000);

	afterAll(async () => {
		// Queues hold ioredis connections; close them so the suite exits even when an assertion fails.
		const queues = await senly?.$queues;
		await Promise.allSettled(
			Object.values(queues ?? {}).map((queue) => queue.close()),
		);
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

	// The wrapper forces asResponse false, so the 201 is not observable in process.
	const createThroughApi = async (email: string) => {
		const created = (await senly.$api.customers.create({
			body: { email, first_name: "Ada" },
		})) as { id: string; first_name: string; email: string };
		expect(created).toMatchObject({ email, first_name: "Ada" });
		expect(created.id).toMatch(/^cus_/);
		return created;
	};

	it("drives POST /customers and PUT /customers/:id in process", async () => {
		const created = await createThroughApi("studio-writes@example.com");

		const updated = (await senly.$api.customers.update({
			params: { id: created.id },
			body: { first_name: "Grace" },
		})) as { id: string; first_name: string };

		expect(updated).toMatchObject({ id: created.id, first_name: "Grace" });

		// Read back through the harness adapter to prove the update committed, not just echoed.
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
		});
		return {
			mode: "PAYMENT" as const,
			customer_id: customer.id,
			success_url: "/billing/success",
			cancel_url: "/billing/cancel",
			line_items: [{ price_id: price.id }],
		};
	};

	it("creates a checkout session through the flat surface without a key", async () => {
		const body = await seedCheckout();

		const first = await senly.checkout.sessions.create(body);
		const second = await senly.checkout.sessions.create(body);

		expect(first.id).toMatch(/^cs_/);
		// A fresh key per call, so a repeated call is a new session rather than a replay.
		expect(second.id).not.toBe(first.id);
	}, 30_000);

	it("replays a flat create when the caller supplies the same key", async () => {
		const body = await seedCheckout();
		const options = { idempotencyKey: `order-${seq}` };

		const first = await senly.checkout.sessions.create(body, options);
		const replay = await senly.checkout.sessions.create(body, options);

		expect(first.id).toMatch(/^cs_/);
		expect(replay.id).toBe(first.id);
	}, 30_000);

	it("creates a payment intent through the flat surface without a key", async () => {
		const { customer_id } = await seedCheckout();

		const intent = await senly.paymentIntents.create({
			amount: 30_000,
			phone_number: "+254700000001",
			customer_id,
		});

		expect(intent.id).toMatch(/^pi_/);
		expect(intent.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
	}, 30_000);

	it("creates a refund through the flat surface without a key", async () => {
		const { customer_id } = await seedCheckout();
		const intent = await database.internalAdapter.createPaymentIntent({
			amount: 30_000,
			currency: Currency.KES,
			phone_number: "+254700000002",
			customer_id,
			provider: PaymentProviders.DARAJA,
		});
		await database.internalAdapter.updatePaymentIntentStatusIfCurrent(
			intent.id,
			[PaymentIntentStatus.REQUIRES_CONFIRMATION],
			{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
		);

		const refund = await senly.refunds.create({
			payment_intent_id: intent.id,
			amount: 10_000,
		});

		expect(refund).toMatchObject({
			amount: 10_000,
			payment_intent_id: intent.id,
		});
	}, 30_000);

	it("rejects a missing customer with an ApiError carrying the code and status", async () => {
		const error = await senly.customers
			.retrieve({ id: "cus_01923f3a-7c2e-7000-8000-0000000000ff" })
			.catch((thrown: unknown) => thrown);

		expect(isApiError(error)).toBe(true);
		expect(error).toMatchObject({
			errorCode: "CUSTOMER_NOT_FOUND",
			statusCode: 404,
		});
	}, 30_000);

	it("rejects invalid input with a VALIDATION_ERROR ApiError naming the field", async () => {
		const error = await senly.customers
			.create({ email: "not-an-email", first_name: "Ada" })
			.catch((thrown: unknown) => thrown);

		expect(isApiError(error)).toBe(true);
		expect(error).toMatchObject({
			errorCode: "VALIDATION_ERROR",
			statusCode: 400,
			context: { param: "email", location: "body" },
		});
	}, 30_000);
});
