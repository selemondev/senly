import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
/**
 * The catalog product, price, meter and discount reads against a real
 * instance.
 *
 * Products, prices and discounts are seeded through `senly.$api` — the
 * SDK's own write path — so every row is exactly what a user's app would
 * write: uuidv7 ids, the default-price join, the archive stamp, the target
 * joins. The searched path reads rows through the model-typed adapter and
 * rebuilds the SDK's shape itself, so the one thing worth proving is that
 * both paths answer the same product.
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

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	discountListQuerySchema,
	priceListQuerySchema,
	productListQuerySchema,
} from "../src/lanes/domain/contract";
import type {
	DiscountList,
	DiscountListQueryInput,
	PriceList,
	PriceListQueryInput,
	ProductList,
	ProductListQueryInput,
} from "../src/lanes/domain/contract";
import { StudioDomainError } from "../src/lanes/domain/errors";
import {
	readDiscountDetail,
	readDiscounts,
	readMeters,
	readPriceDetail,
	readPrices,
	readProductDetail,
	readProducts,
} from "../src/lanes/domain/read";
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
				meters: { create: Callable };
				discounts: { create: Callable; delete: Callable };
			};
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let ctx: DomainContext;
		/** Seeded product ids by name. */
		const ids: Record<string, string> = {};
		/** The detail product's prices, by role. */
		const prices: Record<string, string> = {};
		/** Seeded meter ids, by role. */
		const meters: Record<string, string> = {};
		/** Seeded discount ids, by code. */
		const discounts: Record<string, string> = {};
		/** The customers the wide discount targets, oldest first. */
		const customers: string[] = [];

		const list = (input: ProductListQueryInput): Promise<ProductList> =>
			readProducts(ctx, productListQuerySchema.parse(input));

		/** Walk every page newest-first, as the explorer's pager does. */
		const walk = async (input: ProductListQueryInput) => {
			const pages: ProductList[] = [];
			let cursor: string | undefined;
			for (let step = 0; step < 10; step += 1) {
				const page = await list({ ...input, startingAfter: cursor });
				pages.push(page);
				if (!page.hasMore) break;
				cursor = page.data[page.data.length - 1]?.id;
			}
			return pages;
		};

		const priceList = (input: PriceListQueryInput): Promise<PriceList> =>
			readPrices(ctx, priceListQuerySchema.parse(input));

		const priceIds = (page: PriceList): string[] =>
			page.data.map((price) => price.id);

		/** Walk every price page newest-first, as the prices pager does. */
		const walkPrices = async (input: PriceListQueryInput) => {
			const pages: PriceList[] = [];
			let cursor: string | undefined;
			for (let step = 0; step < 10; step += 1) {
				const page = await priceList({ ...input, startingAfter: cursor });
				pages.push(page);
				if (!page.hasMore) break;
				cursor = page.data[page.data.length - 1]?.id;
			}
			return pages;
		};

		const discountList = (
			input: DiscountListQueryInput,
			now = new Date(),
		): Promise<DiscountList> =>
			readDiscounts(ctx, discountListQuerySchema.parse(input), now);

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
			const pro = await create("Pro plan", {});
			await create("Legacy bundle", { active: false });
			await create("Travel Kit", {});
			await create("Kitchen scale", {});
			// Deleted with only an inactive price: the api refuses to delete a
			// product that still has active ones, so the price outlives it.
			const removed = await create("Removed kit", {});
			prices.orphan = (
				await senly.$api.prices.create({
					body: { product_id: removed, unit_amount: 700, active: false },
				})
			).id;
			await senly.$api.products.delete({ params: { id: removed } });

			const price = (body: Record<string, unknown>) =>
				senly.$api.prices.create({
					body: { product_id: starter, unit_amount: 2500, ...body },
				});
			prices.active = (await price({})).id;
			prices.inactive = (await price({ active: false })).id;
			prices.archived = (await price({})).id;
			await senly.$api.prices.archive({ params: { id: prices.archived } });

			meters.active = (
				await senly.$api.meters.create({
					body: {
						name: "API calls",
						slug: "api_calls",
						event_name: "api.call",
						aggregation: "COUNT",
					},
				})
			).id;
			meters.inactive = (
				await senly.$api.meters.create({
					body: {
						name: "Retired calls",
						slug: "retired_calls",
						event_name: "retired.call",
						aggregation: "COUNT",
						active: false,
					},
				})
			).id;

			const proPrice = async (body: Record<string, unknown>) =>
				(await senly.$api.prices.create({ body: { product_id: pro, ...body } }))
					.id;
			prices.graduated = await proPrice({
				pricing_model: "TIERED",
				usage_aggregation: "SUM",
			});
			// Straight into the table: the SDK's tier create inserts no `id`
			// into a `bigint` key with no default, so it cannot write a row on
			// Postgres. Inserted unbounded-first, so only the read's own
			// ordering can answer them sorted.
			await kit.pool.query(
				`insert into "price_tiers"
					("id", "price_id", "up_to", "unit_amount", "flat_amount")
				values ($2, $1, null, 300, 0), ($3, $1, 100, 400, 1000),
					($4, $1, 10, 500, 0)`,
				[prices.graduated.slice("price_".length), 1, 2, 3],
			);
			prices.metered = await proPrice({
				type: "METERED",
				pricing_model: "PER_UNIT",
				usage_aggregation: "COUNT",
				meter_id: meters.active,
				unit_amount: 5,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			prices.archivedOne = await proPrice({ unit_amount: 100 });
			prices.archivedRecurring = await proPrice({
				type: "RECURRING",
				unit_amount: 200,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			for (const id of [prices.archivedOne, prices.archivedRecurring]) {
				await senly.$api.prices.archive({ params: { id } });
			}

			// The fixture's six discounts, one per state the list tells apart,
			// oldest first.
			const discount = async (code: string, body: Record<string, unknown>) => {
				const created = await senly.$api.discounts.create({
					body: {
						code,
						type: "PERCENTAGE",
						value: 10,
						minimum_amount: 0,
						maximum_discount_amount: 0,
						...body,
					},
				});
				discounts[code] = created.id;
				return created.id;
			};
			const day = 24 * 60 * 60;
			const nowSeconds = Math.floor(Date.now() / 1000);
			await discount("WELCOME20", { value: 20 });
			await discount("KES500OFF", {
				type: "FIXED_AMOUNT",
				value: 50_000,
				minimum_amount: 200_000,
				duration: "FOREVER",
			});
			await discount("WORKSHOP10", {
				duration: "REPEATING",
				duration_in_months: 3,
				product_ids: [starter, ids["Travel Kit"]],
			});
			await discount("SUMMER", {
				value: 15,
				starts_at: nowSeconds - 60 * day,
				expires_at: nowSeconds - 30 * day,
			});
			const launch = await discount("LAUNCH100", {
				type: "FIXED_AMOUNT",
				value: 10_000,
				max_uses: 2,
				max_uses_per_customer: 3,
			});
			const retired = await discount("RETIRED", { value: 5 });
			await senly.$api.discounts.delete({ params: { id: retired } });

			for (let i = 0; i <= DOMAIN_LIST_LIMIT_DEFAULT; i += 1) {
				const customer = await kit.internalAdapter.createCustomer({
					email: `buyer${i}@example.com`,
					first_name: `Buyer ${i}`,
				});
				customers.push(customer.id);
			}
			// No `$api` makes redemptions — checkout and invoicing do — so the
			// SDK's own redemption write stands in for them.
			for (const amount of [10_000, 7_500]) {
				await kit.internalAdapter.createDiscountRedemption({
					discount_id: launch.slice("di_".length),
					customer_id: (customers[0] ?? "").slice("cus_".length),
					discount_amount: amount,
				});
			}
			// One past the targets cap, so the detail has to cap and count. Its
			// prices span two products and a deleted one, so each says whose.
			await discount("VIP", {
				applies_to_all_customers: false,
				customer_ids: customers,
				price_ids: [prices.active, prices.graduated, prices.orphan],
			});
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

			// Back from the last page: the adjacent newer page, newest first.
			const back = await list({
				search: "kit",
				limit: 1,
				endingBefore: pages[1]?.data[0]?.id,
			});
			expect(back.data.map((product) => product.name)).toEqual(["Travel Kit"]);
			expect(back.hasMore).toBe(true);
		});

		it("counts each product's active prices only", async () => {
			const page = await list({ limit: 100 });
			const count = (name: string) =>
				page.data.find((row) => row.id === ids[name])?.priceCount;
			// Starter kit: its default price and `prices.active`; the inactive and archived ones do not count.
			expect(count("Starter kit")).toBe(2);
			// Pro plan: graduated and metered; both archived prices do not count.
			expect(count("Pro plan")).toBe(2);
			expect(count("Travel Kit")).toBe(0);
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

		it("matches LIKE metacharacters in a search term literally", async () => {
			const created = await Promise.all(
				["50% off", "500 off", "Back\\slash", "Backslash"].map(
					async (name) =>
						(await senly.$api.products.create({ body: { name } })).id,
				),
			);
			try {
				const percent = await list({ search: "50%", limit: 100 });
				expect(percent.data.map((p) => p.name)).toEqual(["50% off"]);
				const backslash = await list({ search: "k\\s", limit: 100 });
				expect(backslash.data.map((p) => p.name)).toEqual(["Back\\slash"]);
			} finally {
				for (const id of created) {
					await senly.$api.products.delete({ params: { id } });
				}
			}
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

		it("filters prices on status, the default marked", async () => {
			const starter = ids["Starter kit"] ?? "";
			const all = await priceList({ product: starter });
			const defaultId = all.data.find((price) => price.isDefault)?.id;

			expect(defaultId).toEqual(expect.any(String));
			expect(all.data.filter((price) => price.isDefault)).toHaveLength(1);
			expect(all.data.map((price) => price.productName)).toEqual([
				"Starter kit",
				"Starter kit",
				"Starter kit",
			]);
			// No status is the SDK's own list: every price but the archived.
			expect(priceIds(all)).toEqual([
				prices.inactive,
				prices.active,
				defaultId,
			]);
			expect(
				priceIds(await priceList({ product: starter, status: "active" })),
			).toEqual([prices.active, defaultId]);
			expect(
				priceIds(await priceList({ product: starter, status: "inactive" })),
			).toEqual([prices.inactive]);

			const archived = await priceList({
				product: starter,
				status: "archived",
			});
			expect(priceIds(archived)).toEqual([prices.archived]);
			expect(archived.data[0]?.archivedAt).toEqual(expect.any(String));
			expect(archived.data[0]?.productName).toBe("Starter kit");
			expect(archived.hasMore).toBe(false);
		});

		it("filters prices on type and model, archived included", async () => {
			expect(priceIds(await priceList({ type: "METERED" }))).toEqual([
				prices.metered,
			]);
			expect(priceIds(await priceList({ model: "TIERED" }))).toEqual([
				prices.graduated,
			]);
			expect(
				priceIds(await priceList({ status: "archived", type: "RECURRING" })),
			).toEqual([prices.archivedRecurring]);
		});

		it("names each row's own product on a mixed page", async () => {
			const page = await priceList({ limit: 100 });
			const nameOf = (id: string | undefined) =>
				page.data.find((price) => price.id === id)?.productName;

			expect(nameOf(prices.metered)).toBe("Pro plan");
			expect(nameOf(prices.graduated)).toBe("Pro plan");
			expect(nameOf(prices.active)).toBe("Starter kit");
		});

		it("walks archived prices with the list's cursor contract", async () => {
			const pages = await walkPrices({ status: "archived", limit: 2 });

			expect(pages.map((page) => page.hasMore)).toEqual([true, false]);
			expect(pages.flatMap(priceIds)).toEqual([
				prices.archivedRecurring,
				prices.archivedOne,
				prices.archived,
			]);
			// `endingBefore` is the adjacent newer page, not the newest one.
			const newer = await priceList({
				status: "archived",
				limit: 1,
				endingBefore: prices.archived,
			});
			expect(priceIds(newer)).toEqual([prices.archivedOne]);
			expect(newer.hasMore).toBe(true);
		});

		it("details a graduated price with its tiers in order", async () => {
			const detail = await readPriceDetail(ctx, prices.graduated ?? "");

			expect(detail.price).toMatchObject({
				id: prices.graduated,
				model: "TIERED",
				unitAmount: null,
				meterId: null,
				usageAggregation: "SUM",
				isDefault: false,
			});
			expect(detail.tiers).toEqual([
				{ upTo: 10, unitAmount: 500, flatAmount: 0 },
				{ upTo: 100, unitAmount: 400, flatAmount: 1000 },
				{ upTo: null, unitAmount: 300, flatAmount: 0 },
			]);
			expect(detail.product?.id).toBe(ids["Pro plan"]);
			expect(detail.meter).toBeNull();
			expect(detail.events.map((event) => event.type)).toContain(
				"price.created",
			);
		});

		it("details a metered price with its meter", async () => {
			const detail = await readPriceDetail(ctx, prices.metered ?? "");

			expect(detail.price).toMatchObject({
				type: "METERED",
				unitAmount: 5,
				billingInterval: "MONTH",
				meterId: meters.active,
				usageAggregation: "COUNT",
				transformQuantity: { divideBy: null, round: null },
			});
			expect(detail.tiers).toEqual([]);
			expect(detail.meter).toEqual({
				id: meters.active,
				name: "API calls",
				slug: "api_calls",
				eventName: "api.call",
				aggregation: "COUNT",
				aggregationProperty: null,
				active: true,
				createdAt: expect.any(String),
			});
		});

		it("details an archived price and one whose product is gone", async () => {
			const archived = await readPriceDetail(ctx, prices.archived ?? "");
			expect(archived.price.archivedAt).toEqual(expect.any(String));
			expect(archived.product?.id).toBe(ids["Starter kit"]);

			// The list still shows the orphan, so its row must open a page.
			const listed = await priceList({ status: "inactive", limit: 100 });
			expect(priceIds(listed)).toContain(prices.orphan);
			// A soft-deleted product has no name to show.
			expect(
				listed.data.find((price) => price.id === prices.orphan)?.productName,
			).toBeNull();
			const orphan = await readPriceDetail(ctx, prices.orphan ?? "");
			expect(orphan.price.productId).toBe(ids["Removed kit"]);
			expect(orphan.product).toBeNull();
		});

		it("rejects a malformed and a missing id as unknown_price", async () => {
			const malformed = await rejection(() =>
				readPriceDetail(ctx, "price_nope"),
			);
			expect(malformed.code).toBe("unknown_price");

			const missing = await rejection(() =>
				readPriceDetail(ctx, "price_00000000-0000-4000-8000-000000000000"),
			);
			expect(missing.code).toBe("unknown_price");
		});

		it("lists only the active meters", async () => {
			const listed = await readMeters(ctx, { limit: 100, active: true });
			expect(listed.data.map((meter) => meter.id)).toEqual([meters.active]);
		});

		it("lists live discounts newest first, each with its state", async () => {
			const listed = await discountList({});

			expect(
				listed.data.map((row) => [row.code, row.state, row.timesRedeemed]),
			).toEqual([
				["VIP", "valid", 0],
				["LAUNCH100", "used_up", 2],
				["SUMMER", "expired", 0],
				["WORKSHOP10", "valid", 0],
				["KES500OFF", "valid", 0],
				["WELCOME20", "valid", 0],
			]);
			expect(listed.hasMore).toBe(false);
			expect(listed.data[1]).toMatchObject({
				id: discounts.LAUNCH100,
				type: "FIXED_AMOUNT",
				value: 10_000,
				maxUses: 2,
				startsAt: null,
			});
			expect(listed.data[2]?.expiresAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
		});

		it("decides state on the lane's clock, not the wall's", async () => {
			const early = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
			const listed = await discountList({ code: "SUMMER" }, early);
			expect(listed.data.map((row) => row.state)).toEqual(["scheduled"]);
		});

		it("filters on code case-insensitively and on active", async () => {
			const code = await discountList({ code: "workshop10" });
			expect(code.data.map((row) => row.id)).toEqual([discounts.WORKSHOP10]);

			expect((await discountList({ active: true })).data).toHaveLength(6);
			expect((await discountList({ active: false })).data).toEqual([]);
		});

		it("details a product-scoped discount with its two products", async () => {
			const detail = await readDiscountDetail(
				ctx,
				discounts.WORKSHOP10 ?? "",
				new Date(),
			);

			expect(detail.discount).toMatchObject({
				code: "WORKSHOP10",
				state: "valid",
				duration: "REPEATING",
				durationInMonths: 3,
				appliesToAllProducts: false,
				appliesToAllCustomers: true,
			});
			expect(
				detail.targets.products.map((product) => product.name).sort(),
			).toEqual(["Starter kit", "Travel Kit"]);
			expect(detail.targets.productCount).toBe(2);
			expect(detail.targets.prices).toEqual([]);
			expect(detail.targets.customers).toEqual([]);
			expect(detail.redemptions).toEqual([]);
			expect(detail.events.map((event) => event.type)).toContain(
				"discount.created",
			);
		});

		it("caps each target list at the default page size and counts them all", async () => {
			const detail = await readDiscountDetail(
				ctx,
				discounts.VIP ?? "",
				new Date(),
			);

			expect(detail.targets.customerCount).toBe(DOMAIN_LIST_LIMIT_DEFAULT + 1);
			expect(detail.targets.customers).toHaveLength(DOMAIN_LIST_LIMIT_DEFAULT);
			expect(customers).toEqual(
				expect.arrayContaining(
					detail.targets.customers.map((customer) => customer.id),
				),
			);
			expect(
				Object.fromEntries(
					detail.targets.prices.map((price) => [price.id, price.productName]),
				),
			).toEqual({
				[prices.active ?? ""]: "Starter kit",
				[prices.graduated ?? ""]: "Pro plan",
				[prices.orphan ?? ""]: null,
			});
			expect(detail.targets.priceCount).toBe(3);
		});

		it("details a spent discount with its redemptions", async () => {
			const detail = await readDiscountDetail(
				ctx,
				discounts.LAUNCH100 ?? "",
				new Date(),
			);

			expect(detail.discount.state).toBe("used_up");
			expect(detail.discount.maxUsesPerCustomer).toBe(3);
			expect(
				detail.redemptions.map((redemption) => [
					redemption.customerId,
					redemption.discountAmount,
				]),
			).toEqual(
				expect.arrayContaining([
					[customers[0], 10_000],
					[customers[0], 7_500],
				]),
			);
			expect(detail.redemptions).toHaveLength(2);
		});

		it("hides a deleted discount and rejects bad ids", async () => {
			const codes = (await discountList({ limit: 100 })).data.map(
				(row) => row.code,
			);
			expect(codes).not.toContain("RETIRED");

			for (const id of [
				discounts.RETIRED ?? "",
				"di_nope",
				"di_00000000-0000-4000-8000-000000000000",
			]) {
				const failure = await rejection(() =>
					readDiscountDetail(ctx, id, new Date()),
				);
				expect(failure.code).toBe("unknown_discount");
			}
		});
	},
);
