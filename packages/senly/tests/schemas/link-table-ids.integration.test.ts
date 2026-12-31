import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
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

const bindings: [string, (db: TestDatabase) => SenlyOptions["database"]][] = [
	["generated drizzle adapter", (db) => () => db.adapter],
	["native pg pool", (db) => db.pool],
];

describeIntegration.each(bindings)(
	"database-generated link-table ids via %s",
	(_binding, bind) => {
		const savedStudio = process.env.SENLY_STUDIO;
		const savedNodeEnv = process.env.NODE_ENV;
		const savedSecret = process.env.SENLY_SECRET;

		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;

		beforeAll(async () => {
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			process.env.SENLY_SECRET =
				"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";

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
				appName: "link-table-ids-test",
				baseURL: "http://127.0.0.1:0",
				version: DEFAULT_VERSION,
				database: bind(database),
				// SAFETY: ioredis' overloaded signatures satisfy the adapter's
				// structural client surface; the client is fully compatible.
				redis: ioRedisAdapter({ client: client as never }),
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
			if (savedSecret === undefined) delete process.env.SENLY_SECRET;
			else process.env.SENLY_SECRET = savedSecret;
		}, 120_000);

		beforeEach(async () => {
			await database.reset();
		});

		const createProduct = async (name: string) =>
			// SAFETY: products.create without asResponse returns the created product payload with id.
			(await senly.$api.products.create({ body: { name } })) as { id: string };

		const createTieredPrice = async (productId: string) =>
			// SAFETY: prices.create without asResponse returns the created price payload with id.
			(await senly.$api.prices.create({
				body: {
					product_id: productId,
					pricing_model: "TIERED",
					usage_aggregation: "SUM",
					currency: "KES",
				},
			})) as { id: string };

		const idsIn = async (table: string) =>
			(
				await database.pool.query<{ id: string }>(
					`select id::text as id from "${table}" order by id`,
				)
			).rows.map((row) => Number(row.id));

		it("creates a TIERED price's tiers through POST /prices/:price_id/tiers", async () => {
			const product = await createProduct("Tiered API calls");
			const price = await createTieredPrice(product.id);

			// SAFETY: prices.tiers.create without asResponse returns a tier list payload.
			const created = (await senly.$api.prices.tiers.create({
				params: { price_id: price.id },
				body: {
					tiers: [
						{ up_to: 100, unit_amount: 50 },
						{ up_to: null, unit_amount: 25, flat_amount: 1_000 },
					],
				},
			})) as { data: { id: number; up_to: number | null }[] };

			expect(created.data.map((tier) => tier.up_to)).toEqual([100, null]);
			for (const tier of created.data) {
				expect(Number.isSafeInteger(tier.id)).toBe(true);
			}
			expect(new Set(created.data.map((tier) => tier.id)).size).toBe(2);
			expect(await idsIn("price_tiers")).toEqual(
				created.data.map((tier) => tier.id).sort((a, b) => a - b),
			);

			// SAFETY: prices.tiers.list without asResponse returns a tier list payload.
			const listed = (await senly.$api.prices.tiers.list({
				params: { price_id: price.id },
				query: {},
			})) as { data: { id: number }[] };
			expect(listed.data.map((tier) => tier.id)).toEqual(
				created.data.map((tier) => tier.id),
			);
		}, 30_000);

		// One link kind per case: discounts.create writes products, then prices,
		// then customers, so a combined case would stop at the first broken table.
		it.each([
			["product_ids", "discount_products"],
			["price_ids", "discount_prices"],
			["customer_ids", "discount_customers"],
		] as const)(
			"links a discount on create through %s into %s",
			async (field, table) => {
				const product = await createProduct("Scoped workshop");
				const price = await createTieredPrice(product.id);
				// SAFETY: customers.create without asResponse returns the created customer payload with id.
				const customer = (await senly.$api.customers.create({
					body: { email: "scoped@example.com", first_name: "Ada" },
				})) as { id: string };
				const linked = {
					product_ids: product.id,
					price_ids: price.id,
					customer_ids: customer.id,
				};

				await senly.$api.discounts.create({
					body: {
						code: "SCOPED10",
						percent_off: 10,
						minimum_amount: 0,
						maximum_discount_amount: 0,
						applies_to_all_customers: field !== "customer_ids",
						[field]: [linked[field]],
					},
				});

				const ids = await idsIn(table);
				expect(ids).toHaveLength(1);
				expect(Number.isSafeInteger(ids[0])).toBe(true);
			},
			30_000,
		);

		it("returns a discount's linked ids with their public prefixes and unlinks them on delete", async () => {
			const product = await createProduct("Scoped workshop");
			const price = await createTieredPrice(product.id);
			// SAFETY: customers.create without asResponse returns the created customer payload with id.
			const customer = (await senly.$api.customers.create({
				body: { email: "scoped@example.com", first_name: "Ada" },
			})) as { id: string };
			// SAFETY: discounts.create without asResponse returns the created discount payload with id.
			const discount = (await senly.$api.discounts.create({
				body: {
					code: "SCOPED10",
					percent_off: 10,
					minimum_amount: 0,
					maximum_discount_amount: 0,
					product_ids: [product.id],
					price_ids: [price.id],
					applies_to_all_customers: false,
					customer_ids: [customer.id],
				},
			})) as { id: string };

			const retrieved = await senly.$api.discounts.retrieve({
				params: { id: discount.id },
			});
			expect(retrieved).toMatchObject({
				product_ids: [product.id],
				price_ids: [price.id],
				customer_ids: [customer.id],
			});

			await senly.$api.discounts.delete({ params: { id: discount.id } });
			for (const table of [
				"discount_products",
				"discount_prices",
				"discount_customers",
			]) {
				expect(await idsIn(table)).toEqual([]);
			}
		}, 30_000);

		it("attaches a benefit to a product through POST /products/:id/benefits", async () => {
			const product = await createProduct("Benefit carrier");
			// SAFETY: benefits.create without asResponse returns the created benefit payload with id.
			const benefit = (await senly.$api.benefits.create({
				body: { type: "CUSTOM", name: "Priority support", slug: "priority" },
			})) as { id: string };

			await senly.$api.products.benefits.attach({
				params: { id: product.id },
				body: { benefit_id: benefit.id },
			});

			const ids = await idsIn("product_benefits");
			expect(ids).toHaveLength(1);
			expect(Number.isSafeInteger(ids[0])).toBe(true);
		}, 30_000);
	},
);
