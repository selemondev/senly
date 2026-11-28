import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Currency, Product } from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createSenly } from "@/core/init";
import { defineSenlyPlugin } from "@/core/plugins/types";
import { resetRedis } from "@/core/redis";
import { tunnelEventsToken } from "@/core/security";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import { createTestDatabase } from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";
import { testClockUnavailable } from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const BASE_URL = "http://localhost:3000";
const SECRET =
	"8a1c3e5f7b9d2f4a6c8e0b2d4f6a8c1e3b5d7f9a2c4e6b8d0f1a3c5e7b9d2f4a";
const ENV_OVERRIDES: Record<string, string | undefined> = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	SENLY_WEBHOOK_SECRET: SECRET,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
};

const vatInclusive = defineSenlyPlugin({
	id: "vat-inclusive",
	calculateLineTax: ({ amount, taxRate }) => {
		const taxAmount = Math.round((amount * taxRate) / (100 + taxRate));
		return { amount: amount - taxAmount, taxAmount };
	},
});

describe.skipIf(skip !== null)(
	"SUBSCRIPTION checkout total with a calculateLineTax plugin (real PostgreSQL + Redis)",
	() => {
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;
		const savedEnv: Record<string, string | undefined> = {};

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
				appName: "checkout-line-tax-plugin",
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
				testClocks: true,
				plugins: [vatInclusive],
			});
			await senly.$context;
		}, 120_000);

		afterAll(async () => {
			const queues = await senly?.$queues;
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

		const request = async <T>(method: string, path: string, body?: unknown) => {
			const response = await senly.handler(
				new Request(`${BASE_URL}/api/billing${path}`, {
					method,
					headers: {
						"content-type": "application/json",
						"idempotency-key": crypto.randomUUID(),
						authorization: `Bearer ${tunnelEventsToken(SECRET)}`,
					},
					...(body !== undefined && { body: JSON.stringify(body) }),
				}),
			);
			const text = await response.text();
			// SAFETY: callers name the response shape of the route they call.
			return { status: response.status, json: JSON.parse(text) as T };
		};

		const created = async <T>(path: string, body: unknown): Promise<T> => {
			const result = await request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		test("the public SUBSCRIPTION checkout shows the amount_total its pay call charges, with a VAT-inclusive plugin and a fixed discount", async () => {
			const clock = await created<{ id: string }>("/test_clocks", {
				name: "plugin checkout",
				frozen_time: Math.floor(Date.UTC(2030, 0, 1) / 1000),
			});
			const customer = await created<{ id: string }>("/customers", {
				email: `plugin-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Njeri",
				phone_number: "+254708000001",
				test_clock_id: clock.id,
			});
			const product = await created<{ id: string }>("/products", {
				name: "Studio plan",
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 11_600,
				currency: Currency.KES,
				type: "RECURRING",
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			const discount = await created<{ id: string }>("/discounts", {
				code: `TEN${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
				type: "FIXED_AMOUNT",
				amount_off: 1_000,
				currency: Currency.KES,
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
			});
			const session = await created<{ id: string; public_token: string }>(
				"/checkout/sessions",
				{
					mode: "SUBSCRIPTION",
					customer_id: customer.id,
					success_url: "/thanks",
					cancel_url: "/cancel",
					line_items: [{ price_id: price.id, quantity: 1 }],
					discounts: [{ discount_id: discount.id }],
					checkout: { base_url: "https://shop.example.co.ke" },
				},
			);

			const view = await request<{ amount_total: number }>(
				"GET",
				`/checkout/sessions/public/${session.public_token}`,
			);
			expect(view.status, JSON.stringify(view.json)).toBe(200);

			const paid = await request(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: "254708000001" },
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);
			const { payment_intent_id: intentId } = (
				await request<{ payment_intent_id: string }>(
					"GET",
					`/checkout/sessions/${session.id}`,
				)
			).json;
			const intent = (
				await request<{ amount: number }>("GET", `/payment_intents/${intentId}`)
			).json;

			expect(view.json.amount_total).toBe(intent.amount);
		}, 120_000);

		test("a SUBSCRIPTION checkout with a VAT-inclusive plugin and no discount shows and charges the VAT-inclusive price", async () => {
			const clock = await created<{ id: string }>("/test_clocks", {
				name: "plugin checkout, no discount",
				frozen_time: Math.floor(Date.UTC(2030, 0, 1) / 1000),
			});
			const customer = await created<{ id: string }>("/customers", {
				email: `plugin-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Njeri",
				phone_number: "+254708000003",
				test_clock_id: clock.id,
			});
			const product = await created<{ id: string }>("/products", {
				name: "Studio plan, no discount",
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 11_600,
				currency: Currency.KES,
				type: "RECURRING",
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			const session = await created<{ id: string; public_token: string }>(
				"/checkout/sessions",
				{
					mode: "SUBSCRIPTION",
					customer_id: customer.id,
					success_url: "/thanks",
					cancel_url: "/cancel",
					line_items: [{ price_id: price.id, quantity: 1 }],
					checkout: { base_url: "https://shop.example.co.ke" },
				},
			);

			const view = await request<{ amount_total: number }>(
				"GET",
				`/checkout/sessions/public/${session.public_token}`,
			);
			expect(view.status, JSON.stringify(view.json)).toBe(200);

			const paid = await request(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: "254708000003" },
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);
			const { payment_intent_id: intentId } = (
				await request<{ payment_intent_id: string }>(
					"GET",
					`/checkout/sessions/${session.id}`,
				)
			).json;
			const intent = (
				await request<{ amount: number }>("GET", `/payment_intents/${intentId}`)
			).json;

			expect(view.json.amount_total).toBe(11_600);
			expect(intent.amount).toBe(11_600);
		}, 120_000);

		test("a PAYMENT checkout with a VAT-inclusive plugin and a fixed discount charges 16% VAT on the net amount it collects", async () => {
			const customer = await created<{ id: string }>("/customers", {
				email: `plugin-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Kamau",
				phone_number: "+254708000002",
			});
			const product = await created<{ id: string }>("/products", {
				name: "Field kit",
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 11_600,
				currency: Currency.KES,
				type: "ONE_TIME",
			});
			const discount = await created<{ id: string }>("/discounts", {
				code: `KIT${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
				type: "FIXED_AMOUNT",
				amount_off: 1_000,
				currency: Currency.KES,
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
			});
			const session = await created<{ public_token: string }>(
				"/checkout/sessions",
				{
					mode: "PAYMENT",
					customer_id: customer.id,
					success_url: "/thanks",
					cancel_url: "/cancel",
					line_items: [{ price_id: price.id, quantity: 1 }],
					discounts: [{ discount_id: discount.id }],
					checkout: { base_url: "https://shop.example.co.ke" },
				},
			);

			const view = (
				await request<{ amount_tax: number; amount_total: number }>(
					"GET",
					`/checkout/sessions/public/${session.public_token}`,
				)
			).json;
			const net = view.amount_total - view.amount_tax;

			expect({ net, tax: view.amount_tax }).toEqual({
				net,
				tax: Math.round(net * 0.16),
			});
		}, 120_000);
	},
);
