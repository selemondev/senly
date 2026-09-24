/**
 * Cursor-paged lists page the way Stripe's do.
 *
 * A list has one order: `id` newest first for the shared pager, `(key, id)`
 * for the keyset lists (events, usage records and meter events newest first,
 * subscription schedules soonest first). `starting_after = x` serves the rows
 * just after `x` in that order, `ending_before = x` the rows just before it:
 * the adjacent previous page, not the first one. `has_more` says whether more
 * rows lie beyond the page in the direction being paged.
 *
 * The rows here carry ids that are NOT in `created_at` order: fixed seed ids
 * (as the Studio fixture and imported data have) mixed with runtime uuidv7
 * ids, with `created_at` values deliberately out of step with both. A list
 * that sorts on `created_at` while its cursor compares `id` repeats and skips
 * rows across pages. The keyset lists also get rows that tie on their sort
 * key, in groups larger than a page, inserted out of id order.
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
 * Hold `list` to the cursor contract over rows whose list order is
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
	const first = expected[0];
	if (!first) throw new Error("list is empty");
	const beforeFirst = await list(PAGE_SIZE, undefined, first);
	expect(beforeFirst).toMatchObject({ data: [], has_more: false });
};

/** A uuid no seeded row carries. */
const UNKNOWN_ID = "00000000-0000-4000-8000-0000000000ff";

/**
 * {@link expectStripePaging} for a keyset list, plus: a cursor id that matches
 * no row is ignored, and either cursor then serves the first page in list
 * order (never reversed).
 */
const expectKeysetPaging = async (list: Lister, expected: string[]) => {
	await expectStripePaging(list, expected);
	for (const page of [
		await list(PAGE_SIZE, UNKNOWN_ID),
		await list(PAGE_SIZE, undefined, UNKNOWN_ID),
	]) {
		expect(ids(page)).toEqual(expected.slice(0, PAGE_SIZE));
		expect(page.has_more).toBe(true);
	}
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

type KeyedRow = { id: string; at: Date };

/**
 * The seed ids on three sort-key values: a tie group of three (larger than a
 * page, so it spans a page boundary) and two of two. Rows are inserted in
 * seed order, which is not id order inside any group.
 */
const KEY_SLOTS = [1, 0, 1, 2, 1, 0, 2];
const tiedRows = (): KeyedRow[] =>
	seedIds().map((id, index) => ({
		id,
		at: createdAt(KEY_SLOTS[index] ?? 0),
	}));

/** Ids in `(at, id)` order, both in `direction`. */
const inKeysetOrder = (rows: KeyedRow[], direction: "asc" | "desc") =>
	[...rows]
		.sort((a, b) => {
			const order =
				a.at.getTime() - b.at.getTime() ||
				(a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
			return direction === "asc" ? order : -order;
		})
		.map((row) => row.id);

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
		 * Seed events on tied created_at values, out of step with their ids, and
		 * return their ids in list order (newest first).
		 */
		const seedEvents = async () => {
			const rows = tiedRows();
			for (const row of rows) {
				await database.pool.query(
					`insert into events
					   (id, type, data, api_version, idempotency_key, delivery_count, created_at)
					 values ($1, 'customer.created', '{}', '2026-08-27', $3, 0, $2)`,
					[row.id, row.at, `evt-key-${row.id}`],
				);
			}
			return inKeysetOrder(rows, "desc");
		};

		it("pages events both ways on (created_at, id)", async () => {
			await expectKeysetPaging(
				(limit, after, before) => internal.listEvents(limit, after, before),
				await seedEvents(),
			);
		}, 30_000);

		it("pages events it created itself", async () => {
			// createEvent's timestamps must read back at the precision they are
			// stored with, or the keyset comparison on the cursor row misses rows.
			for (let index = 0; index < 5; index++) {
				await internal.createEvent({
					type: "customer.created",
					data: {},
					api_version: "2026-08-27",
				});
			}
			const { rows } = await database.pool.query<{ id: string; ms: boolean }>(
				`select id, created_at = date_trunc('milliseconds', created_at) as ms
				 from events order by created_at desc, id desc`,
			);
			expect(rows.map((row) => row.ms)).toEqual(rows.map(() => true));
			await expectKeysetPaging(
				(limit, after, before) => internal.listEvents(limit, after, before),
				rows.map((row) => row.id),
			);
		}, 30_000);

		const seedSubscription = async () => {
			const [customerId, productId, priceId, subscriptionId, itemId] = [
				uuidv7(),
				uuidv7(),
				uuidv7(),
				uuidv7(),
				uuidv7(),
			];
			await database.pool.query(
				`insert into customers (id, first_name, email, updated_at)
				 values ($1, 'Ada', 'ada@example.com', now())`,
				[customerId],
			);
			await seedProducts([productId]);
			await database.pool.query(
				`insert into prices (id, product_id, unit_amount, created_at, updated_at)
				 values ($1, $2, 100, now(), now())`,
				[priceId, productId],
			);
			await database.pool.query(
				`insert into subscriptions
				   (id, customer_id, current_period_start, current_period_end)
				 values ($1, $2, now(), now() + interval '30 days')`,
				[subscriptionId, customerId],
			);
			await database.pool.query(
				`insert into subscription_items (id, subscription_id, price_id, updated_at)
				 values ($1, $2, $3, now())`,
				[itemId, subscriptionId, priceId],
			);
			return { customerId, subscriptionId, itemId };
		};

		it("pages usage records both ways on (recorded_at, id)", async () => {
			const { subscriptionId, itemId } = await seedSubscription();
			const rows = tiedRows();
			for (const row of rows) {
				await database.pool.query(
					`insert into usage_records
					   (id, subscription_id, subscription_item_id, quantity, recorded_at, idempotency_key)
					 values ($1, $2, $3, 1, $4, $5)`,
					[row.id, subscriptionId, itemId, row.at, `ur-key-${row.id}`],
				);
			}
			await expectKeysetPaging(
				(limit, after, before) =>
					internal.listUsageRecords(limit, after, before),
				inKeysetOrder(rows, "desc"),
			);
		}, 30_000);

		it("pages meter events both ways on (timestamp, id)", async () => {
			const rows = tiedRows();
			for (const row of rows) {
				await database.pool.query(
					`insert into usage_events
					   (id, external_customer_id, name, idempotency_key, timestamp)
					 values ($1, 'ext-1', 'api_call', $2, $3)`,
					[row.id, `uev-key-${row.id}`, row.at],
				);
			}
			await expectKeysetPaging(
				(limit, after, before) =>
					internal.listUsageEvents(limit, after, before),
				inKeysetOrder(rows, "desc"),
			);
		}, 30_000);

		it("pages subscription schedules both ways on (scheduled_at, id), soonest first", async () => {
			const { customerId, subscriptionId } = await seedSubscription();
			const rows = tiedRows();
			for (const row of rows) {
				await database.pool.query(
					`insert into subscription_schedules
					   (id, subscription_id, customer_id, scheduled_at,
					    cancel_at_scheduled_time, updated_at)
					 values ($1, $2, $3, $4, true, now())`,
					[row.id, subscriptionId, customerId, row.at],
				);
			}
			await expectKeysetPaging(
				(limit, after, before) =>
					internal.listSubscriptionSchedules(limit, after, before),
				inKeysetOrder(rows, "asc"),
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
