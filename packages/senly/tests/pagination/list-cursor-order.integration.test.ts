/**
 * Cursor-paged lists page on the key they sort by.
 *
 * The rows here carry ids that are NOT in `created_at` order: fixed seed ids
 * (as the Studio fixture and imported data have) mixed with runtime uuidv7
 * ids, with `created_at` values deliberately out of step with both. A list
 * that sorts on `created_at` while its cursor compares `id` repeats and skips
 * rows across pages.
 *
 * The cursor semantics are the lists' existing ones: newest id first,
 * `ending_before = x` selects rows with a lower id (the next, older page —
 * the direction Studio pages), `starting_after = x` rows with a higher id.
 *
 * Runs twice: through the harness's generated drizzle adapter and through the
 * runtime-backed adapter a native `pg` pool gets (the binding the Studio
 * fixture uses).
 */
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { createPostgresRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import type { InternalAdapter } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const describeIntegration = integrationUnavailableReason()
	? describe.skip
	: describe;

type Page = { data: Array<{ id: string }>; has_more: boolean };
type Lister = (
	limit: number,
	startingAfter?: string,
	endingBefore?: string,
) => Promise<Page>;

const PAGE_SIZE = 2;
const MAX_PAGES = 20;

/** Bare uuids of a page's rows (responses carry prefixed ids such as `price_…`). */
const ids = (page: Page) =>
	page.data.map((row) => row.id.replace(/^[a-z]+_/, ""));

/**
 * Walk `list` page by page through `ending_before = <last id>` and hold it to
 * the cursor contract: each row once, no gaps, pages in list order, `has_more`
 * true until the last page; `starting_after` selects exactly the rows above
 * its cursor, in list order. And the list order itself is `expected`.
 */
const expectPagingCovers = async (list: Lister, expected: string[]) => {
	const full = await list(100);
	expect(full.has_more).toBe(false);
	const listed = ids(full);

	const pages: string[][] = [];
	const hasMore: boolean[] = [];
	let cursor: string | undefined;
	for (let i = 0; i < MAX_PAGES; i++) {
		const page = await list(PAGE_SIZE, undefined, cursor);
		pages.push(ids(page));
		hasMore.push(page.has_more);
		if (!page.has_more) break;
		cursor = page.data.at(-1)?.id;
	}
	const walked = pages.flat();
	expect(walked.length - new Set(walked).size, "rows repeated").toBe(0);
	expect(walked).toEqual(listed);
	expect(pages.slice(0, -1).every((p) => p.length === PAGE_SIZE)).toBe(true);
	expect(hasMore.slice(0, -1).every(Boolean)).toBe(true);

	const pivot = full.data[3]?.id;
	if (!pivot) throw new Error("list too short");
	expect(ids(await list(100, pivot))).toEqual(listed.slice(0, 3));

	expect(listed).toEqual(expected);
};

/**
 * Seed ids for 7 rows, oldest `created_at` first. Two are runtime uuidv7 ids
 * (they sort above every fixed id yet hold the OLDEST timestamps); the fixed
 * ids are permuted against their timestamps.
 */
const seedIds = () => [
	uuidv7(),
	uuidv7(),
	"00000000-0000-4000-8000-000000000005",
	"00000000-0000-4000-8000-000000000001",
	"00000000-0000-4000-8000-000000000007",
	"00000000-0000-4000-8000-000000000003",
	"00000000-0000-4000-8000-000000000002",
];

const BASE = Date.UTC(2026, 0, 1);
const createdAt = (index: number) => new Date(BASE + index * 60_000);

const byIdDesc = (rows: string[]) =>
	[...rows].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));

const bindings: [string, (db: TestDatabase) => Promise<InternalAdapter>][] = [
	["generated drizzle adapter", async (db) => db.internalAdapter],
	[
		"native pg pool runtime",
		async (db) => {
			const runtime = await createPostgresRuntime(db.pool, {
				portableSchema: senlySchema,
			});
			// SAFETY: the drizzle query path reads almost nothing from
			// `SenlyOptions`; the harness builds its adapter the same way.
			const options = { version: "2026-08-27" } as unknown as SenlyOptions;
			return createInternalAdapter(drizzleAdapter(runtime)(options));
		},
	],
];

describeIntegration.each(bindings)(
	"cursor pagination order via %s",
	(_binding, bind) => {
		let database: TestDatabase;
		let internal: InternalAdapter;

		beforeAll(async () => {
			database = await createTestDatabase();
			internal = await bind(database);
		}, 120_000);

		afterAll(async () => {
			await database?.teardown();
		}, 120_000);

		beforeEach(async () => {
			await database.reset();
		});

		const seedProducts = async (rowIds: string[]) => {
			for (const [index, id] of rowIds.entries()) {
				await database.pool.query(
					`insert into products (id, name, normalized_name, created_at, updated_at)
					 values ($1, $2, $2, $3, $3)`,
					[id, `product ${index}`, createdAt(index)],
				);
			}
		};

		it("pages products without repeats or gaps", async () => {
			const rowIds = seedIds();
			await seedProducts(rowIds);
			await expectPagingCovers(
				(limit, after, before) => internal.listProducts(limit, after, before),
				byIdDesc(rowIds),
			);
		}, 30_000);

		it("pages prices without repeats or gaps", async () => {
			const productId = uuidv7();
			await seedProducts([productId]);
			const rowIds = seedIds();
			for (const [index, id] of rowIds.entries()) {
				await database.pool.query(
					`insert into prices (id, product_id, unit_amount, created_at, updated_at)
					 values ($1, $2, 100, $3, $3)`,
					[id, productId, createdAt(index)],
				);
			}
			await expectPagingCovers(
				(limit, after, before) => internal.listPrices(limit, after, before),
				byIdDesc(rowIds),
			);
		}, 30_000);

		it("pages discounts without repeats or gaps", async () => {
			const rowIds = seedIds();
			for (const [index, id] of rowIds.entries()) {
				await database.pool.query(
					`insert into discounts
					   (id, code, normalized_code, value, minimum_amount,
					    maximum_discount_amount, created_at, updated_at)
					 values ($1, $2, $2, 10, 0, 0, $3, $3)`,
					[id, `CODE${index}`, createdAt(index)],
				);
			}
			await expectPagingCovers(
				(limit, after, before) => internal.listDiscounts(limit, after, before),
				byIdDesc(rowIds),
			);
		}, 30_000);
	},
);
