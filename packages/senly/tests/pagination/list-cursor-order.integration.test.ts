import { InvoiceStatus } from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { createPostgresRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import type { InternalAdapter } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";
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

const ids = (page: Page) =>
	page.data.map((row) => row.id.replace(/^[a-z]+_/, ""));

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

const UNKNOWN_ID = "00000000-0000-4000-8000-0000000000ff";

const expectCursorRefused = async (list: Lister, cursors: string[]) => {
	for (const cursor of cursors) {
		for (const param of ["starting_after", "ending_before"] as const) {
			let refused: unknown;
			try {
				await (param === "starting_after"
					? list(PAGE_SIZE, cursor)
					: list(PAGE_SIZE, undefined, cursor));
			} catch (error) {
				refused = error;
			}
			expect(refused, `${param}=${JSON.stringify(cursor)}`).toMatchObject({
				errorCode: "INVALID_CURSOR",
				statusCode: 400,
				context: { param, location: "query" },
			});
		}
	}
};

const UUID_TABLE_BAD_CURSORS = [
	UNKNOWN_ID,
	`evt_${UNKNOWN_ID}`,
	"not-a-cursor",
	"42",
	"",
];

const expectKeysetPaging = async (list: Lister, expected: string[]) => {
	await expectStripePaging(list, expected);
	await expectCursorRefused(list, UUID_TABLE_BAD_CURSORS);
};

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

const KEY_SLOTS = [1, 0, 1, 2, 1, 0, 2];
const tiedRows = (): KeyedRow[] =>
	seedIds().map((id, index) => ({
		id,
		at: createdAt(KEY_SLOTS[index] ?? 0),
	}));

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
			// SAFETY: the drizzle query path reads almost nothing from SenlyOptions; the harness builds its adapter the same way.
			const options = partialFake<SenlyOptions>({ version: "2026-11-26" });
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
			const list: Lister = (limit, after, before) =>
				internal.listProducts(limit, after, before);
			await expectStripePaging(list, byIdDesc(rowIds));
			await expectCursorRefused(list, UUID_TABLE_BAD_CURSORS);
		}, 30_000);

		it("pages products oldest first both ways", async () => {
			const rowIds = seedIds();
			await seedProducts(rowIds);
			await expectStripePaging(
				(limit, after, before) =>
					internal.listProducts(limit, after, before, undefined, "asc"),
				byIdDesc(rowIds).reverse(),
			);
		}, 30_000);

		it("lists invoices in any of several statuses", async () => {
			const customerId = uuidv7();
			await database.pool.query(
				`insert into customers (id, first_name, email, updated_at)
				 values ($1, 'Ada', 'ada@example.com', now())`,
				[customerId],
			);
			const statuses = ["DRAFT", "OPEN", "PAID", "VOID", "OPEN"];
			const rowIds = statuses.map(() => uuidv7());
			for (const [index, id] of rowIds.entries()) {
				await database.pool.query(
					`insert into invoices (currency, id, number, customer_id, status, updated_at)
					 values ('KES', $1, $2, $3, $4, now())`,
					[id, `INV-${index}`, customerId, statuses[index]],
				);
			}
			const wanted = rowIds.filter((_, index) =>
				["OPEN", "PAID"].includes(statuses[index] ?? ""),
			);

			const many = await internal.listInvoices(100, undefined, undefined, {
				status: [InvoiceStatus.OPEN, InvoiceStatus.PAID],
			});
			const one = await internal.listInvoices(100, undefined, undefined, {
				status: InvoiceStatus.PAID,
			});

			expect(ids(many)).toEqual(byIdDesc(wanted));
			expect(ids(one)).toEqual([rowIds[2]]);
		}, 30_000);

		it("pages prices both ways", async () => {
			const productId = uuidv7();
			await seedProducts([productId]);
			const rowIds = seedIds();
			for (const [index, id] of rowIds.entries()) {
				await database.pool.query(
					`insert into prices (currency, id, product_id, unit_amount, created_at, updated_at)
					 values ('KES', $1, $2, 100, $3, $3)`,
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
					   (id, code, normalized_code, value, amount_off, currency, minimum_amount,
					    maximum_discount_amount, created_at, updated_at)
					 values ($1, $2, $2, 10, 10, 'KES', 0, 0, $3, $3)`,
					[id, `CODE${index}`, createdAt(index)],
				);
			}
			await expectStripePaging(
				(limit, after, before) => internal.listDiscounts(limit, after, before),
				byIdDesc(rowIds),
			);
		}, 30_000);

		const seedEvents = async () => {
			const rows = tiedRows();
			for (const row of rows) {
				await database.pool.query(
					`insert into events
					   (id, type, data, api_version, idempotency_key, delivery_count, created_at)
					 values ($1, 'customer.created', '{}', '2026-11-26', $3, 0, $2)`,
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

		it("pages events oldest first both ways on (created_at, id)", async () => {
			const newestFirst = await seedEvents();
			await expectKeysetPaging(
				(limit, after, before) =>
					internal.listEvents(limit, after, before, undefined, "asc"),
				[...newestFirst].reverse(),
			);
		}, 30_000);

		it("pages events of one type both ways when other types share their creation times", async () => {
			const expected = await seedEvents();
			for (const row of tiedRows()) {
				await database.pool.query(
					`insert into events
					   (id, type, data, api_version, idempotency_key, delivery_count, created_at)
					 values ($1, 'invoice.paid', '{}', '2026-11-26', $3, 0, $2)`,
					[uuidv7(), row.at, `evt-other-${row.id}`],
				);
			}
			await expectStripePaging(
				(limit, after, before) =>
					internal.listEvents(limit, after, before, {
						type: "customer.created",
					}),
				expected,
			);
		}, 30_000);

		it("pages events it created itself", async () => {
			for (let index = 0; index < 5; index++) {
				await internal.createEvent({
					type: "customer.created",
					data: {},
					api_version: "2026-11-26",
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
				`insert into prices (currency, id, product_id, unit_amount, created_at, updated_at)
				 values ('KES', $1, $2, 100, now(), now())`,
				[priceId, productId],
			);
			await database.pool.query(
				`insert into subscriptions
				   (currency, id, customer_id, current_period_start, current_period_end)
				 values ('KES', $1, $2, now(), now() + interval '30 days')`,
				[subscriptionId, customerId],
			);
			await database.pool.query(
				`insert into subscription_items (id, subscription_id, price_id, updated_at)
				 values ($1, $2, $3, now())`,
				[itemId, subscriptionId, priceId],
			);
			return { customerId, subscriptionId, itemId, priceId };
		};

		it("pages usage records both ways on (recorded_at, id)", async () => {
			const { subscriptionId, itemId, priceId } = await seedSubscription();
			const rows = tiedRows();
			for (const row of rows) {
				await database.pool.query(
					`insert into usage_records
					   (id, subscription_id, subscription_item_id, price_id, quantity, recorded_at, idempotency_key)
					 values ($1, $2, $3, $4, 1, $5, $6)`,
					[row.id, subscriptionId, itemId, priceId, row.at, `ur-key-${row.id}`],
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

		it("pages subscription schedules both ways on (created_at, id), newest first", async () => {
			const { customerId, subscriptionId } = await seedSubscription();
			const rows = tiedRows();
			for (const row of rows) {
				await database.pool.query(
					`insert into subscription_schedules
					   (id, subscription_id, customer_id, status, phases, created_at, updated_at)
					 values ($1, $2, $3, 'COMPLETED', '[]'::jsonb, $4, now())`,
					[row.id, subscriptionId, customerId, row.at],
				);
			}
			await expectKeysetPaging(
				(limit, after, before) =>
					internal.listSubscriptionSchedules(limit, after, before),
				inKeysetOrder(rows, "desc"),
			);
		}, 30_000);

		it("refuses an unknown or malformed invoice line item cursor, and pages by a known one", async () => {
			const [customerId, invoiceId] = [uuidv7(), uuidv7()];
			await database.pool.query(
				`insert into customers (id, first_name, email, updated_at)
				 values ($1, 'Ada', 'ada@example.com', now())`,
				[customerId],
			);
			await database.pool.query(
				`insert into invoices (currency, id, number, customer_id, updated_at)
				 values ('KES', $1, 'INV-1', $2, now())`,
				[invoiceId, customerId],
			);
			const { rows } = await database.pool.query<{ id: string }>(
				`insert into invoice_line_items (currency, invoice_id, description, quantity, unit_amount, amount)
				 select 'KES', $1, 'line ' || n, 1, 100, 100 from generate_series(1, 3) as n
				 returning id`,
				[invoiceId],
			);
			const lineIds = rows.map((row) => Number(row.id)).sort((a, b) => b - a);
			const list: Lister = (limit, after, before) =>
				internal.listInvoiceItems(limit, after, before, undefined);

			await expectCursorRefused(list, [
				"il_999999",
				"999999",
				"il_0",
				"il_abc",
				"il_9223372036854775808",
				UNKNOWN_ID,
				"",
			]);
			const page = await list(PAGE_SIZE, `il_${lineIds[0]}`);
			expect(page.data.map((row) => row.id)).toEqual(
				lineIds.slice(1).map((id) => `il_${id}`),
			);
		}, 30_000);

		const walk = async (list: Lister, pageSize: number) => {
			const forward: Page[] = [await list(pageSize)];
			for (let i = 0; forward.at(-1)?.has_more && i < MAX_PAGES; i++) {
				forward.push(await list(pageSize, forward.at(-1)?.data.at(-1)?.id));
			}
			const backward: Page[] = [];
			let cursor = forward.at(-1)?.data[0]?.id;
			for (let i = 0; cursor && i < MAX_PAGES; i++) {
				const page = await list(pageSize, undefined, cursor);
				if (page.data.length === 0) break;
				backward.unshift(page);
				cursor = page.has_more ? page.data[0]?.id : undefined;
			}
			const lastForward = forward.at(-1);
			if (!lastForward) throw new Error("forward walk is empty");
			return {
				forward: forward.map(ids),
				backward: [...backward, lastForward].map(ids),
			};
		};

		it.each([
			{
				name: "events",
				column: "created_at",
				insert: `insert into events
				   (id, type, data, api_version, idempotency_key, delivery_count, created_at)
				 select gen_random_uuid(), 'customer.created', '{}', '2026-11-26',
				        'tied-' || n, 0, $1
				 from generate_series(1, 250) as n`,
				list: (): Lister => (limit, after, before) =>
					internal.listEvents(limit, after, before),
			},
			{
				name: "usage_events",
				column: "timestamp",
				insert: `insert into usage_events
				   (id, external_customer_id, name, idempotency_key, timestamp)
				 select gen_random_uuid(), 'ext-1', 'api_call', 'tied-' || n, $1
				 from generate_series(1, 250) as n`,
				list: (): Lister => (limit, after, before) =>
					internal.listUsageEvents(limit, after, before),
			},
		])(
			"pages 250 $name rows sharing one $column by 100 with no repeats or gaps",
			async ({ name, column, insert, list }) => {
				await database.pool.query(insert, [createdAt(0)]);
				const { rows } = await database.pool.query<{ id: string }>(
					`select id from ${name} order by "${column}" desc, id desc`,
				);

				const { forward, backward } = await walk(list(), 100);

				expect(forward.map((page) => page.length)).toEqual([100, 100, 50]);
				expect(forward.flat()).toEqual(rows.map((row) => row.id));
				expect(new Set(forward.flat()).size).toBe(250);
				expect(backward).toEqual(forward);
			},
			60_000,
		);
	},
);
