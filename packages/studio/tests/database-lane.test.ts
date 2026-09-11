/**
 * The database lane against real PostgreSQL.
 *
 * Every assertion here needs a real server: `pg_class.reltuples`, the
 * `read only` transaction's refusal to write, and `statement_timeout`
 * cancelling a statement are all server behaviours, and they are exactly the
 * behaviours the lane's safety fence rests on. The harness spins a throwaway
 * `postgres:16-alpine`, applies the generated Senly schema, and hands back the
 * `pg` Pool the lane detects the same way it would in a real app.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { createDatabaseLane } from "../src/lanes/database";
import type { DatabaseLane } from "../src/lanes/database";
import { ROWS_LIMIT_MAX } from "../src/lanes/database/contract";
import type {
	CellValue,
	RowsPage,
	RowsQuery,
	SchemaSnapshot,
	TableMeta,
} from "../src/lanes/database/contract";
import { StudioDatabaseError } from "../src/lanes/database/errors";
import { resolveSqlExecutor } from "../src/lanes/database/executor";

const skip = integrationUnavailableReason();

/** `senly.$schema` reduced to what the lane reads: the declared table names. */
const SENLY_SCHEMA = {
	tables: [
		{ name: "customers" },
		{ name: "products" },
		{ name: "discount_customers" },
	],
};

const NOTES = [
	{ title: "alpha", body: "50% off deal", score: "10.50" },
	{ title: "bravo", body: null, score: "20.00" },
	{ title: "charlie", body: "plain", score: "30.00" },
	{ title: "delta", body: "another 50 percent", score: "40.00" },
	{ title: "echo", body: "last", score: "50.00" },
];

const tableOf = (snapshot: SchemaSnapshot, name: string): TableMeta => {
	const found = snapshot.tables.find(
		(table) => table.schema === "public" && table.name === name,
	);
	if (found === undefined) throw new Error(`snapshot has no table ${name}`);
	return found;
};

const columnOf = (table: TableMeta, name: string) => {
	const found = table.columns.find((column) => column.name === name);
	if (found === undefined) {
		throw new Error(`${table.name} has no column ${name}`);
	}
	return found;
};

const cells = (page: RowsPage, column: string): CellValue[] => {
	const index = page.columns.indexOf(column);
	if (index === -1) throw new Error(`page has no column ${column}`);
	return page.rows.map((row) => row[index] ?? null);
};

const notesQuery = (overrides: Partial<RowsQuery> = {}): RowsQuery => ({
	table: "app_notes",
	schema: "public",
	limit: 10,
	offset: 0,
	filters: [],
	...overrides,
});

/** Assert the lane rejected, and hand back the error for code assertions. */
const rejection = async (
	run: () => Promise<unknown>,
): Promise<StudioDatabaseError> => {
	try {
		await run();
	} catch (error) {
		if (error instanceof StudioDatabaseError) return error;
		throw error;
	}
	throw new Error("expected the lane to reject, but it resolved");
};

describe.skipIf(skip !== null)("studio database lane (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let lane: DatabaseLane;
	let snapshot: SchemaSnapshot;
	/** Captured before any ANALYZE, while reltuples is still unknown. */
	let unanalyzed: SchemaSnapshot;

	beforeAll(async () => {
		kit = await createTestDatabase();

		// An app-owned table alongside the Senly schema: identity primary key,
		// nullable text, numeric, jsonb and bytea all in one place.
		await kit.pool.query(`create table app_notes (
			id bigint generated always as identity primary key,
			title text not null,
			body text,
			score numeric(10,2) not null,
			tags jsonb,
			payload bytea,
			created_at timestamptz not null default now()
		)`);
		await kit.pool.query(
			"create unique index app_notes_title_idx on app_notes (title)",
		);

		lane = createDatabaseLane({
			database: kit.pool,
			schemaIR: SENLY_SCHEMA,
			readOnly: true,
		});

		unanalyzed = await lane.schema();

		for (const note of NOTES) {
			await kit.pool.query(
				`insert into app_notes (title, body, score, tags, payload)
				 values ($1, $2, $3, $4, $5)`,
				[
					note.title,
					note.body,
					note.score,
					JSON.stringify({
						tier: "gold",
						labels: [1, 2],
						nested: { ok: true },
					}),
					Buffer.from([1, 2, 3]),
				],
			);
		}
		await kit.pool.query("analyze app_notes");

		snapshot = await lane.refresh();
	}, 180_000);

	afterAll(async () => {
		await lane?.close();
		await kit?.teardown();
	});

	it("introspects the senly schema: keys, indexes, enums and ownership", () => {
		const customers = tableOf(snapshot, "customers");
		expect(customers.senlyOwned).toBe(true);
		expect(customers.primaryKey).toEqual(["id"]);
		expect(columnOf(customers, "id").isPrimaryKey).toBe(true);

		const emailIndex = customers.indexes.find(
			(index) => index.name === "customer_email_idx",
		);
		expect(emailIndex).toEqual({
			name: "customer_email_idx",
			columns: ["email"],
			unique: true,
		});
		// A primary key is reported as the key, not duplicated as an index.
		expect(customers.indexes.map((index) => index.name)).not.toContain(
			"customers_pkey",
		);

		expect(columnOf(customers, "email")).toMatchObject({
			dataType: "character varying",
			nullable: false,
			maxLength: 255,
			isUnique: true,
		});
		expect(columnOf(customers, "metadata")).toMatchObject({
			dataType: "jsonb",
			nullable: true,
			hasDefault: false,
		});
		expect(columnOf(customers, "created_at")).toMatchObject({
			dataType: "timestamp with time zone",
			hasDefault: true,
		});

		// Enum members come from pg_enum, in declaration order.
		expect(columnOf(tableOf(snapshot, "products"), "type")).toMatchObject({
			dataType: "product_type",
			enumValues: ["good", "service"],
		});

		const notes = tableOf(snapshot, "app_notes");
		expect(notes.senlyOwned).toBe(false);
		expect(columnOf(notes, "id")).toMatchObject({
			isPrimaryKey: true,
			isGenerated: true,
			hasDefault: true,
		});
	});

	it("reports foreign key edges with their referential actions", () => {
		const edge = tableOf(snapshot, "discount_customers").foreignKeys.find(
			(fk) => fk.referencedTable === "customers",
		);
		expect(edge).toMatchObject({
			columns: ["customer_id"],
			referencedTable: "customers",
			referencedColumns: ["id"],
			onDelete: "CASCADE",
			// `no action` is the default; the lane reports nothing configured.
			onUpdate: null,
		});
	});

	it("reads pg_class.reltuples: unknown before ANALYZE, a count after", () => {
		expect(tableOf(unanalyzed, "app_notes").approximateRowCount).toBeNull();
		expect(tableOf(snapshot, "app_notes").approximateRowCount).toBe(
			NOTES.length,
		);
	});

	it("sorts both directions", async () => {
		const ascending = await lane.rows(
			notesQuery({ sort: { column: "title", direction: "asc" } }),
		);
		const descending = await lane.rows(
			notesQuery({ sort: { column: "title", direction: "desc" } }),
		);

		expect(cells(ascending, "title")).toEqual([
			"alpha",
			"bravo",
			"charlie",
			"delta",
			"echo",
		]);
		expect(cells(descending, "title")).toEqual(
			[...cells(ascending, "title")].reverse(),
		);
	});

	it("pages by offset without gaps or repeats", async () => {
		const first = await lane.rows(notesQuery({ limit: 2, offset: 0 }));
		const second = await lane.rows(notesQuery({ limit: 2, offset: 2 }));
		const last = await lane.rows(notesQuery({ limit: 2, offset: 4 }));
		const past = await lane.rows(notesQuery({ limit: 2, offset: 5 }));

		expect(cells(first, "title")).toEqual(["alpha", "bravo"]);
		expect(cells(second, "title")).toEqual(["charlie", "delta"]);
		// A partial final page, then nothing: the primary key keeps the order
		// stable across requests.
		expect(cells(last, "title")).toEqual(["echo"]);
		expect(past.rows).toEqual([]);
		expect(first.offset).toBe(0);
		expect(last.offset).toBe(4);
	});

	it("applies every filter operator", async () => {
		const titles = async (
			filters: RowsQuery["filters"],
		): Promise<CellValue[]> =>
			cells(await lane.rows(notesQuery({ filters })), "title");

		expect(
			await titles([{ column: "title", operator: "eq", value: "charlie" }]),
		).toEqual(["charlie"]);
		expect(
			await titles([{ column: "title", operator: "ne", value: "charlie" }]),
		).toEqual(["alpha", "bravo", "delta", "echo"]);
		expect(
			await titles([{ column: "title", operator: "starts_with", value: "ch" }]),
		).toEqual(["charlie"]);
		expect(
			await titles([{ column: "body", operator: "contains", value: "plain" }]),
		).toEqual(["charlie"]);

		// Numeric comparisons bind the value and let postgres coerce it.
		expect(
			await titles([{ column: "score", operator: "gt", value: "40" }]),
		).toEqual(["echo"]);
		expect(
			await titles([{ column: "score", operator: "gte", value: "40" }]),
		).toEqual(["delta", "echo"]);
		expect(
			await titles([{ column: "score", operator: "lt", value: "20" }]),
		).toEqual(["alpha"]);
		expect(
			await titles([{ column: "score", operator: "lte", value: "20" }]),
		).toEqual(["alpha", "bravo"]);

		expect(await titles([{ column: "body", operator: "is_null" }])).toEqual([
			"bravo",
		]);
		expect(await titles([{ column: "body", operator: "is_not_null" }])).toEqual(
			["alpha", "charlie", "delta", "echo"],
		);
	});

	it("escapes wildcards so `contains` searches for a literal %", async () => {
		const page = await lane.rows(
			notesQuery({
				filters: [{ column: "body", operator: "contains", value: "50%" }],
			}),
		);
		// "another 50 percent" also contains "50" — an unescaped `%` would
		// match it, and an unescaped `_`-style wildcard would match more still.
		expect(cells(page, "title")).toEqual(["alpha"]);
	});

	it("counts rows, with and without filters", async () => {
		const all = await lane.count({
			table: "app_notes",
			schema: "public",
			filters: [],
		});
		const filtered = await lane.count({
			table: "app_notes",
			schema: "public",
			filters: [{ column: "score", operator: "gte", value: "30" }],
		});

		expect(all.count).toBe(NOTES.length);
		expect(filtered).toMatchObject({
			table: "app_notes",
			schema: "public",
			count: 3,
		});
		expect(all.tookMs).toBeGreaterThanOrEqual(0);
	});

	it("encodes cells JSON-safely", async () => {
		const page = await lane.rows(
			notesQuery({
				filters: [{ column: "title", operator: "eq", value: "alpha" }],
			}),
		);

		// Column order follows the snapshot's ordinal positions.
		expect(page.columns).toEqual([
			"id",
			"title",
			"body",
			"score",
			"tags",
			"payload",
			"created_at",
		]);
		// bigint and numeric keep their precision as decimal strings.
		expect(cells(page, "id")[0]).toBe("1");
		expect(cells(page, "score")[0]).toBe("10.50");
		// jsonb round-trips through the wire unchanged.
		expect(cells(page, "tags")[0]).toEqual({
			tier: "gold",
			labels: [1, 2],
			nested: { ok: true },
		});
		expect(cells(page, "payload")[0]).toEqual({
			$bytes: Buffer.from([1, 2, 3]).toString("base64"),
			length: 3,
		});
		expect(cells(page, "created_at")[0]).toMatch(
			/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
		);
		expect(JSON.parse(JSON.stringify(page.rows))).toEqual(page.rows);
	});

	it("never reads more rows than its maximum, whatever the limit", async () => {
		// The wire schema rejects an over-max `limit` with `invalid_query`
		// (see `tests/database-routes.test.ts`); this clamp is the lane's own
		// bound, so an in-process caller cannot widen the read either.
		const page = await lane.rows(notesQuery({ limit: ROWS_LIMIT_MAX + 1 }));
		expect(page.limit).toBe(ROWS_LIMIT_MAX);

		const within = await lane.rows(notesQuery({ limit: 3 }));
		expect(within.limit).toBe(3);
		expect(within.rows).toHaveLength(3);
	});

	it("rejects identifiers that are not in the snapshot", async () => {
		expect(
			(await rejection(() => lane.rows(notesQuery({ table: "nope" })))).code,
		).toBe("unknown_table");
		expect(
			(await rejection(() => lane.rows(notesQuery({ schema: "other" })))).code,
		).toBe("unknown_table");
		expect(
			(
				await rejection(() =>
					lane.rows(notesQuery({ sort: { column: "nope", direction: "asc" } })),
				)
			).code,
		).toBe("unknown_column");
		expect(
			(
				await rejection(() =>
					lane.rows(
						notesQuery({
							filters: [{ column: "nope", operator: "eq", value: "x" }],
						}),
					),
				)
			).code,
		).toBe("unknown_column");
		expect(
			(
				await rejection(() =>
					lane.count({
						table: "app_notes",
						schema: "public",
						filters: [{ column: "nope", operator: "is_null" }],
					}),
				)
			).code,
		).toBe("unknown_column");
	});

	it("cannot write: the transaction is read only at the server", async () => {
		const executor = resolveSqlExecutor(kit.pool);
		const error = await rejection(() =>
			executor.query(
				"insert into app_notes (title, score) values ('injected', 1)",
				[],
			),
		);

		expect(error.code).toBe("query_failed");
		expect(error.message).toContain("read-only transaction");
		// The rejected write left nothing behind, and no stack leaked.
		expect(error.message).not.toContain("\n");
		const after = await lane.count({
			table: "app_notes",
			schema: "public",
			filters: [],
		});
		expect(after.count).toBe(NOTES.length);
	});

	it("maps a cancelled statement to the timeout code", async () => {
		// A 50ms budget against a one-second sleep: postgres cancels the
		// statement with SQLSTATE 57014, which the lane reports as `timeout`.
		const executor = resolveSqlExecutor(kit.pool, 50);
		const error = await rejection(() =>
			executor.query("select pg_sleep(1)", []),
		);
		expect(error.code).toBe("timeout");
	});

	it("keeps working after a cancelled statement", async () => {
		const page = await lane.rows(notesQuery({ limit: 1 }));
		expect(page.rows).toHaveLength(1);
	});
});

describe("studio database lane without a readable driver", () => {
	it("reports no_sql_access for an adapter factory", async () => {
		const lane = createDatabaseLane({
			// What `createSenly({ database: drizzleAdapter(db) })` leaves behind.
			database: () => ({ id: "adapter" }),
			schemaIR: SENLY_SCHEMA,
			readOnly: true,
		});

		const error = await rejection(() => lane.schema());
		expect(error.code).toBe("no_sql_access");
		expect(error.message).toContain("adapter factory");
		expect((await rejection(() => lane.rows(notesQuery()))).code).toBe(
			"no_sql_access",
		);
	});

	it("reports unsupported_dialect for a mysql2 pool and for junk", () => {
		expect(() => resolveSqlExecutor({ getConnection: () => ({}) })).toThrow(
			/mysql2/,
		);
		expect(() => resolveSqlExecutor({ nothing: true })).toThrow(
			/could not recognize/,
		);
	});
});
