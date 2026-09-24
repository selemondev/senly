import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
/**
 * The catalog product reads against a real instance.
 *
 * Products and prices are seeded through `senly.$api` — the SDK's own write
 * path — so every row is exactly what a user's app would write: uuidv7 ids,
 * the default-price join, the archive stamp. The searched path reads rows
 * through the model-typed adapter and rebuilds the SDK's shape itself, so
 * the one thing worth proving is that both paths answer the same product.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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

import { productListQuerySchema } from "../src/lanes/domain/contract";
import type {
	ProductList,
	ProductListQueryInput,
} from "../src/lanes/domain/contract";
import { StudioDomainError } from "../src/lanes/domain/errors";
import { readProductDetail, readProducts } from "../src/lanes/domain/read";
import type { DomainContext } from "../src/lanes/domain/read";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();

/** One `$api` callable as the suite invokes it. */
type Callable = (context: {
	body?: unknown;
	params?: Record<string, string>;
}) => Promise<{ id: string }>;

/** Assert the read rejected, and hand back the error for code assertions. */
const rejection = async (
	run: () => Promise<unknown>,
): Promise<StudioDomainError> => {
	try {
		await run();
	} catch (error) {
		if (error instanceof StudioDomainError) return error;
		throw error;
	}
	throw new Error("expected the read to reject, but it resolved");
};

describe.skipIf(skip !== null)(
	"studio domain reads catalog (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		let senly: {
			$context: Promise<DomainContext>;
			$api: {
				products: { create: Callable; delete: Callable };
				prices: { create: Callable; archive: Callable };
			};
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let ctx: DomainContext;
		/** Seeded product ids by name. */
		const ids: Record<string, string> = {};
		/** The detail product's prices, by role. */
		const prices: Record<string, string> = {};

		const list = (input: ProductListQueryInput): Promise<ProductList> =>
			readProducts(ctx, productListQuerySchema.parse(input));

		/** Walk every page newest-first, as the explorer's pager does. */
		const walk = async (input: ProductListQueryInput) => {
			const pages: ProductList[] = [];
			let cursor: string | undefined;
			for (let step = 0; step < 10; step += 1) {
				const page = await list({ ...input, endingBefore: cursor });
				pages.push(page);
				if (!page.hasMore) break;
				cursor = page.data[page.data.length - 1]?.id;
			}
			return pages;
		};

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();

			// The same two switches launchStudio sets before importing the
			// app module: studio mode skips schedulers and env validation.
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: the instance's public type is `Payment`, which studio
			// never imports; the suite reaches its members structurally.
			senly = createSenly({
				appName: "studio-catalog-reads-test",
				baseURL: "http://127.0.0.1:4983",
				secret: "studio-catalog-reads-test-secret",
				database: kit.pool,
				// SAFETY: bridge ioredis' overloaded signatures onto the
				// adapter's structural client surface, as the core suites do.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;
			ctx = await senly.$context;

			const create = async (name: string, body: Record<string, unknown>) => {
				const product = await senly.$api.products.create({
					body: { name, ...body },
				});
				ids[name] = product.id;
				return product.id;
			};

			// Oldest first; the explorer lists newest first.
			const starter = await create("Starter kit", {
				tax: 16,
				default_price_data: { unit_amount: 1000 },
			});
			await create("Pro plan", {});
			await create("Legacy bundle", { active: false });
			await create("Travel Kit", {});
			await create("Kitchen scale", {});
			// Deleted with no prices: the api refuses to delete a product
			// that still has active ones.
			const removed = await create("Removed kit", {});
			await senly.$api.products.delete({ params: { id: removed } });

			const price = (body: Record<string, unknown>) =>
				senly.$api.prices.create({
					body: { product_id: starter, unit_amount: 2500, ...body },
				});
			prices.active = (await price({})).id;
			prices.inactive = (await price({ active: false })).id;
			prices.archived = (await price({})).id;
			await senly.$api.prices.archive({ params: { id: prices.archived } });
		}, 240_000);

		afterAll(async () => {
			// BullMQ queues hold ioredis connections; close them or the suite
			// hangs after the last assertion.
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("filters on active", async () => {
			const inactive = await list({ active: false });
			expect(inactive.data.map((product) => product.name)).toEqual([
				"Legacy bundle",
			]);
			expect(inactive.hasMore).toBe(false);
		});

		it("walks every live product once, newest first", async () => {
			const pages = await walk({ limit: 2 });

			expect(pages.map((page) => page.hasMore)).toEqual([true, true, false]);
			expect(
				pages.flatMap((page) => page.data.map((product) => product.name)),
			).toEqual([
				"Kitchen scale",
				"Travel Kit",
				"Legacy bundle",
				"Pro plan",
				"Starter kit",
			]);
		});

		it("searches names case-insensitively and answers the list's row", async () => {
			const found = await list({ search: "KIT" });
			const names = found.data.map((product) => product.name);
			expect(names).toContain("Starter kit");
			expect(names).not.toContain("Pro plan");

			// The searched row is rebuilt from columns; it must be the very
			// row the SDK's own list answers, default price included.
			const listed = await list({});
			const fromList = listed.data.find((p) => p.name === "Starter kit");
			const fromSearch = found.data.find((p) => p.name === "Starter kit");
			expect(fromSearch).toEqual(fromList);
			expect(fromSearch?.defaultPrice).toMatchObject({
				unitAmount: 1000,
				isDefault: true,
			});
		});

		it("walks search pages like the list does", async () => {
			const pages = await walk({ search: "kit", limit: 2 });

			expect(pages.map((page) => page.hasMore)).toEqual([true, false]);
			expect(
				pages.flatMap((page) => page.data.map((product) => product.name)),
			).toEqual(["Kitchen scale", "Travel Kit", "Starter kit"]);
		});

		it("orders a search as the list does, by id rather than created_at", async () => {
			// uuidv7 ids follow creation, so the two orders only part when a
			// row's created_at does not: back-date the newest product. Both
			// reads page on id, so neither may move it.
			const newest = [(ids["Kitchen scale"] ?? "").slice("prod_".length)];
			await kit.pool.query(
				"update products set created_at = created_at - interval '1 day' where id = $1",
				newest,
			);
			try {
				const listed = await list({ limit: 100 });
				const searched = await list({ search: "kit", limit: 100 });
				const names = searched.data.map((product) => product.name);

				expect(names).toEqual(["Kitchen scale", "Travel Kit", "Starter kit"]);
				expect(names).toEqual(
					listed.data
						.map((product) => product.name)
						.filter((name) => name.toLowerCase().includes("kit")),
				);
			} finally {
				await kit.pool.query(
					"update products set created_at = created_at + interval '1 day' where id = $1",
					newest,
				);
			}
		});

		it("never shows a soft-deleted product", async () => {
			const listed = await list({ limit: 100 });
			const searched = await list({ search: "Removed", limit: 100 });

			expect(listed.data.map((p) => p.id)).not.toContain(ids["Removed kit"]);
			expect(searched.data).toEqual([]);
			const missing = await rejection(() =>
				readProductDetail(ctx, ids["Removed kit"] ?? ""),
			);
			expect(missing.code).toBe("unknown_product");
		});

		it("details a product with every price, the archived apart", async () => {
			const starter = ids["Starter kit"] ?? "";
			const detail = await readProductDetail(ctx, starter);

			expect(detail.product.id).toBe(starter);
			expect(detail.product.name).toBe("Starter kit");
			// The SDK's product payload omits `tax`; the row read supplies it.
			expect(detail.product.tax).toBe(16);

			const defaultId = detail.product.defaultPrice?.id;
			expect(detail.prices.map((p) => p.id).sort()).toEqual(
				[defaultId, prices.active, prices.inactive].sort(),
			);
			expect(detail.prices.filter((p) => p.isDefault)).toHaveLength(1);
			expect(detail.prices.find((p) => p.isDefault)?.id).toBe(defaultId);
			expect(detail.prices.find((p) => p.id === prices.inactive)?.active).toBe(
				false,
			);

			expect(detail.archivedPrices.map((p) => p.id)).toEqual([prices.archived]);
			expect(detail.archivedPrices[0]?.archivedAt).toEqual(expect.any(String));
			expect(detail.archivedPriceCount).toBe(1);

			expect(detail.events.length).toBeGreaterThan(0);
			expect(detail.events.map((event) => event.type)).toContain(
				"product.created",
			);
		});

		it("reads a package_dimensions no SDK wrote as none, and still details the product", async () => {
			const starter = ids["Starter kit"] ?? "";
			// A migration, a seed or raw SQL can write any JSON to the column.
			const store = (value: unknown) =>
				kit.pool.query(
					"update products set package_dimensions = $1 where id = $2",
					[
						value === null ? null : JSON.stringify(value),
						starter.slice("prod_".length),
					],
				);
			try {
				const flat = { height: 4, length: 30, weight: 450, width: 20.5 };
				await store(flat);
				const good = await readProductDetail(ctx, starter);
				expect(good.product.packageDimensions).toEqual(flat);

				await store({
					unit: "cm",
					box: { height: 4.5, width: 8, length: 14 },
					weight: { value: 220, unit: "g" },
				});
				const nested = await readProductDetail(ctx, starter);
				expect(nested.product.packageDimensions).toBeNull();
				expect(nested.prices).toHaveLength(good.prices.length);
				expect(nested.events).toEqual(good.events);
			} finally {
				await store(null);
			}
		});

		it("rejects a malformed and a missing id as unknown_product", async () => {
			const malformed = await rejection(() =>
				readProductDetail(ctx, "prod_nope"),
			);
			expect(malformed.code).toBe("unknown_product");

			const missing = await rejection(() =>
				readProductDetail(ctx, "prod_00000000-0000-4000-8000-000000000000"),
			);
			expect(missing.code).toBe("unknown_product");
		});
	},
);
