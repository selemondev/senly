import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Product } from "@senly/shared";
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
const ENV_OVERRIDES = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	SENLY_SECRET: SECRET,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
} satisfies Record<string, string | undefined>;

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue | undefined };

const vatInclusive = defineSenlyPlugin({
	id: "vat-inclusive",
	calculateLineTax: ({ amount, taxRate }) => {
		const taxAmount = Math.round((amount * taxRate) / (100 + taxRate));
		return { amount: amount - taxAmount, taxAmount };
	},
});

describe.skipIf(skip !== null)(
	"invoice and PAYMENT checkout totals with a calculateLineTax plugin (real PostgreSQL + Redis)",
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
				appName: "invoice-line-tax-plugin",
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

		const request = async <T>(
			method: string,
			path: string,
			body?: JsonValue,
		) => {
			const init: RequestInit = {
				method,
				headers: {
					"content-type": "application/json",
					"idempotency-key": crypto.randomUUID(),
					authorization: `Bearer ${tunnelEventsToken(SECRET)}`,
				},
			};
			if (body !== undefined) init.body = JSON.stringify(body);
			const response = await senly.handler(
				new Request(`${BASE_URL}/api/billing${path}`, init),
			);
			const text = await response.text();
			// SAFETY: callers name the response shape of the route they call.
			return { status: response.status, json: JSON.parse(text) as T };
		};

		const created = async <T>(path: string, body: JsonValue): Promise<T> => {
			const result = await request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		type InvoiceTotals = {
			subtotal: number;
			tax: number;
			total: number;
			status: string;
		};

		test("a VAT-inclusive plugin splits an invoice line into price and VAT, keeps the total at the line amount, and finalizing changes nothing", async () => {
			const customer = await created<{ id: string }>("/customers", {
				email: `plugin-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Achieng",
				phone_number: "+254712000778",
			});
			const product = await created<{ id: string }>("/products", {
				name: "Field notebook",
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 999,
				currency: "USD",
				type: "ONE_TIME",
			});
			const invoice = await created<{ id: string }>("/invoices", {
				customer_id: customer.id,
				currency: "USD",
				collection_method: "SEND_INVOICE",
				days_until_due: 7,
			});
			await created("/invoice_line_items", {
				invoice_id: invoice.id,
				price_id: price.id,
				description: "Field notebook",
				quantity: 3,
				unit_amount: 999,
				currency: "USD",
			});

			const draft = await request<InvoiceTotals>(
				"GET",
				`/invoices/${invoice.id}`,
			);
			const finalized = await request<InvoiceTotals>(
				"POST",
				`/invoices/${invoice.id}/finalize`,
				{},
			);
			const open = await request<InvoiceTotals>(
				"GET",
				`/invoices/${invoice.id}`,
			);

			expect(draft.json).toMatchObject({
				subtotal: 2_584,
				tax: 413,
				total: 2_997,
			});
			expect(finalized.status, JSON.stringify(finalized.json)).toBe(200);
			expect(open.json).toMatchObject({
				status: "OPEN",
				subtotal: 2_584,
				tax: 413,
				total: 2_997,
			});
		}, 120_000);

		test("a PAYMENT checkout of the same line shows the same subtotal, VAT and total as the invoice", async () => {
			const customer = await created<{ id: string }>("/customers", {
				email: `plugin-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Achieng",
				phone_number: "+254712000779",
			});
			const product = await created<{ id: string }>("/products", {
				name: "Field notebook, checkout",
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 999,
				currency: "USD",
				type: "ONE_TIME",
			});
			const session = await created<{ public_token: string }>(
				"/checkout/sessions",
				{
					mode: "PAYMENT",
					customer_id: customer.id,
					success_url: "/thanks",
					cancel_url: "/cancel",
					line_items: [{ price_id: price.id, quantity: 3 }],
					checkout: { base_url: "https://shop.example.co.ke" },
				},
			);

			const view = await request<{
				amount_subtotal: number;
				amount_tax: number;
				amount_total: number;
			}>("GET", `/checkout/sessions/public/${session.public_token}`);

			expect(view.json).toMatchObject({
				amount_subtotal: 2_584,
				amount_tax: 413,
				amount_total: 2_997,
			});
		}, 120_000);
	},
);
