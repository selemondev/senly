import { randomUUID } from "node:crypto";

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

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
const SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";

const ENV_OVERRIDES = {
	NODE_ENV: "test",
	SENLY_STUDIO: undefined,
	SENLY_SECRET: SECRET,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
} satisfies Record<string, string | undefined>;

// STRUCTURAL: captures any rejected promise reason so callers can assert on statusCode and errorCode.
const rejection = async (call: Promise<unknown>): Promise<unknown> => {
	try {
		await call;
		return null;
	} catch (error) {
		return error;
	}
};

let phoneSeq = 0;
const uniquePhone = () =>
	`+2547${String(Date.now() % 10_000_000).padStart(7, "0")}${phoneSeq++ % 10}`.slice(
		0,
		13,
	);

describe.skipIf(unavailable !== null)(
	"edge inputs through the in-process API (real PostgreSQL + Redis)",
	() => {
		const savedEnv: Record<string, string | undefined> = {};
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;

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
				appName: "edge-inputs",
				baseURL: "http://localhost:3000",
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
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}, 120_000);

		const monthlyPrice = async () => {
			const product = await senly.products.create({ name: `Plan ${uuidv7()}` });
			const price = await senly.prices.create({
				product_id: product.id,
				type: "RECURRING",
				unit_amount: 100_000,
				currency: "KES",
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			return price.id;
		};

		const newCustomer = () =>
			senly.customers.create({
				email: `${uuidv7()}@example.com`,
				first_name: "Wanjiku",
				phone_number: uniquePhone(),
			});

		test("a customer created with external_id cus_<uuid> keeps that external_id", async () => {
			const externalId = `cus_${uuidv7()}`;

			const customer = await senly.customers.create({
				email: `${uuidv7()}@example.com`,
				first_name: "Wanjiku",
				external_id: externalId,
			});

			expect(customer.external_id).toBe(externalId);
		});

		test("customer metadata nested 5,000 levels deep (10 KB) is rejected with 400 VALIDATION_ERROR", async () => {
			const depth = 5_000;
			const metadata = JSON.parse(
				`{"a":${"[".repeat(depth)}${"]".repeat(depth)}}`,
			);

			const error = await rejection(
				senly.customers.create({
					email: `${uuidv7()}@example.com`,
					first_name: "Wanjiku",
					metadata,
				}),
			);

			expect(error).toMatchObject({
				statusCode: 400,
				errorCode: "VALIDATION_ERROR",
			});
		});

		test("customer metadata with 500,000 array entries or object keys is rejected with 400, not 500", async () => {
			const wideObject: Record<string, number> = {};
			for (let i = 0; i < 500_000; i += 1) wideObject[`k${i}`] = i;
			const wideArray = Array.from({ length: 500_000 }, () => 1);

			for (const metadata of [{ wide: wideArray }, { wide: wideObject }]) {
				const error = await rejection(
					senly.customers.create({
						email: `${uuidv7()}@example.com`,
						first_name: "Wanjiku",
						metadata,
					}),
				);
				expect(error).toMatchObject({
					statusCode: 400,
					errorCode: "VALIDATION_ERROR",
				});
			}
		});

		test("a subscription with trial_end sent in milliseconds is rejected with 400, not 500", async () => {
			const priceId = await monthlyPrice();
			const customer = await newCustomer();

			const error = await rejection(
				senly.subscriptions.create(
					{
						customer_id: customer.id,
						items: [{ price_id: priceId }],
						trial_end: Date.now(),
					},
					{ idempotencyKey: `edge-${randomUUID()}` },
				),
			);

			expect(error).toMatchObject({ statusCode: 400 });
		});

		test("a subscription with trial_end 731 days ahead is rejected with 400 VALIDATION_ERROR", async () => {
			const priceId = await monthlyPrice();
			const customer = await newCustomer();

			const error = await rejection(
				senly.subscriptions.create(
					{
						customer_id: customer.id,
						items: [{ price_id: priceId }],
						trial_end: Math.floor(Date.now() / 1000) + 731 * 86_400,
					},
					{ idempotencyKey: `edge-${randomUUID()}` },
				),
			);

			expect(error).toMatchObject({
				statusCode: 400,
				errorCode: "VALIDATION_ERROR",
			});
		});

		test("a subscription with trial_period_days 1,000,000,000 is rejected with 400, not 500", async () => {
			const priceId = await monthlyPrice();
			const customer = await newCustomer();

			const error = await rejection(
				senly.subscriptions.create(
					{
						customer_id: customer.id,
						items: [{ price_id: priceId }],
						trial_period_days: 1_000_000_000,
					},
					{ idempotencyKey: `edge-${randomUUID()}` },
				),
			);

			expect(error).toMatchObject({ statusCode: 400 });
		});

		test("retrieving invoice item il_99999999999999999999 answers the same 404 as any unknown invoice item", async () => {
			const unknown = await rejection(
				senly.invoiceItems.retrieve({ id: "il_123456789" }),
			);
			expect(unknown).toMatchObject({
				statusCode: 404,
				errorCode: "INVOICE_ITEM_NOT_FOUND",
			});

			const oversized = await rejection(
				senly.invoiceItems.retrieve({ id: "il_99999999999999999999" }),
			);

			expect(oversized).toMatchObject({
				statusCode: 404,
				errorCode: "INVOICE_ITEM_NOT_FOUND",
			});
		});
	},
);
