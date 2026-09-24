/**
 * Cursor-paged lists page the way Stripe's do.
 *
 * A list is newest first on its sort key (`id` for the shared pager,
 * `created_at` for events). `starting_after = x` serves the rows just older
 * than `x`, `ending_before = x` the rows just newer than it: the adjacent
 * previous page, not the newest one. `has_more` says whether more rows lie
 * beyond the page in the direction being paged.
 *
 * The rows here carry ids that are NOT in `created_at` order: fixed seed ids
 * (as the Studio fixture and imported data have) mixed with runtime uuidv7
 * ids, with `created_at` values deliberately out of step with both. A list
 * that sorts on `created_at` while its cursor compares `id` repeats and skips
 * rows across pages.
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
 * Hold `list` to the cursor contract over rows whose newest-first order is
 * `expected`:
 *
 * - the unpaged list is `expected`;
 * - paging forward through `starting_after = <last id>` visits every row once,
 *   in list order, with `has_more` true on every page but the last;
 * - paging back from the last page through `ending_before = <first id>`
 *   returns exactly the earlier forward pages, adjacent and in reverse, with
 *   `has_more` true on every page but the first.
 */
const expectStripePaging = async (list: Lister, expected: string[]) => {
	const full = await list(100);
	expect(full.has_more).toBe(false);
	expect(ids(full)).toEqual(expected);

	const forward: Page[] = [await list(PAGE_SIZE)];
	for (let i = 0; forward.at(-1)?.has_more && i < MAX_PAGES; i++) {
		const last = forward.at(-1)?.data.at(-1)?.id;
		forward.push(await list(PAGE_SIZE, last));
	}
	const walked = forward.flatMap(ids);
	expect(walked.length - new Set(walked).size, "rows repeated").toBe(0);
	expect(walked).toEqual(expected);
	expect(forward.map((page) => page.has_more)).toEqual(
		forward.map((_, index) => index < forward.length - 1),
	);
	expect(forward.map((page) => page.data.length)).toEqual(
		forward.map((_, index) =>
			index < forward.length - 1
				? PAGE_SIZE
				: expected.length - PAGE_SIZE * index,
		),
	);

	const backward: Page[] = [];
	let cursor = forward.at(-1)?.data[0]?.id;
	for (let i = 0; cursor && i < MAX_PAGES; i++) {
		const page = await list(PAGE_SIZE, undefined, cursor);
		if (page.data.length === 0) break;
		backward.push(page);
		cursor = page.has_more ? page.data[0]?.id : undefined;
	}
	const earlier = forward.slice(0, -1).reverse();
	expect(backward.map(ids)).toEqual(earlier.map(ids));
	expect(backward.map((page) => page.has_more)).toEqual(
		backward.map((_, index) => index < backward.length - 1),
	);

	const newest = expected[0];
	if (!newest) throw new Error("list is empty");
	const beforeNewest = await list(PAGE_SIZE, undefined, newest);
	expect(beforeNewest).toMatchObject({ data: [], has_more: false });
};

/**
 * Seed ids for 7 rows, oldest `created_at` first. Two are runtime uuidv7 ids
 * (they sort above every fixed id yet hold the OLDEST timestamps); the fixed
 * ids are shuffled against their timestamps.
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
	"cursor pagination via %s",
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

		it("pages products both ways", async () => {
			const rowIds = seedIds();
			await seedProducts(rowIds);
			await expectStripePaging(
				(limit, after, before) => internal.listProducts(limit, after, before),
				byIdDesc(rowIds),
			);
		}, 30_000);

		it("pages prices both ways", async () => {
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
			await expectStripePaging(
				(limit, after, before) => internal.listPrices(limit, after, before),
				byIdDesc(rowIds),
			);
		}, 30_000);

		it("pages discounts both ways", async () => {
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
			await expectStripePaging(
				(limit, after, before) => internal.listDiscounts(limit, after, before),
				byIdDesc(rowIds),
			);
		}, 30_000);

		/**
		 * Seed events whose created_at order is out of step with their ids and
		 * return their ids newest first. Timestamps are distinct: an unpaged
		 * page does not break created_at ties by id yet.
		 */
		const seedEvents = async () => {
			const rows = seedIds().map((id, index) => ({ id, at: createdAt(index) }));
			for (const row of rows) {
				await database.pool.query(
					`insert into events
					   (id, type, data, api_version, idempotency_key, delivery_count, created_at)
					 values ($1, 'customer.created', '{}', '2026-08-27', $3, 0, $2)`,
					[row.id, row.at, `evt-key-${row.id}`],
				);
			}
			return rows.map((row) => row.id).reverse();
		};

		it("pages events both ways on created_at", async () => {
			const newestFirst = await seedEvents();
			await expectStripePaging(
				(limit, after, before) => internal.listEvents(limit, after, before),
				newestFirst,
			);
		}, 30_000);

		it("serves the newest events, newest first, for an unknown ending_before", async () => {
			const newestFirst = await seedEvents();
			const page = await internal.listEvents(PAGE_SIZE, undefined, uuidv7());
			expect(ids(page)).toEqual(newestFirst.slice(0, PAGE_SIZE));
			expect(page.has_more).toBe(true);
		}, 30_000);
	},
);
