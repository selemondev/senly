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
import * as z from "zod";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { createDatabaseLane } from "../src/lanes/database";
import type { DatabaseLane } from "../src/lanes/database";
import {
	explainNodeSchema,
	QUERY_BYTES_MAX,
	QUERY_RUNS_MAX,
	ROWS_LIMIT_MAX,
} from "../src/lanes/database/contract";
import type {
	CellValue,
	QueryRequest,
	RowsPage,
	RowsQuery,
	SchemaSnapshot,
	TableMeta,
} from "../src/lanes/database/contract";
import { StudioDatabaseError } from "../src/lanes/database/errors";
import { resolveSqlExecutor } from "../src/lanes/database/executor";
import type { SqlExecutor } from "../src/lanes/database/executor";
import { classifyStatement, runQuery } from "../src/lanes/database/run";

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

/** What a `pg` client answers: rows keyed by column, plus the column list. */
type DriverRows = {
	rows: Record<string, unknown>[];
	fields: { name: string }[];
};

/** The config form of `pg`'s `query`, which is the one the lane sends. */
type PgQuery = { text: string; values: readonly unknown[]; rowMode?: "array" };

/**
 * What the console's own statements answer. The probe carries both facts the
 * run reads back before it opens anything — its backend, and proof that no
 * transaction was already open on this connection — so a fake that answers it
 * with `own: true` is stating that the connection arrived clean.
 */
const answer = (text: string): DriverRows => {
	if (text.startsWith("select pg_backend_pid")) {
		return {
			rows: [{ pid: 4242, own: true }],
			fields: [{ name: "pid" }, { name: "own" }],
		};
	}
	if (text.startsWith("fetch forward"))
		return { rows: [{ n: 1 }], fields: [{ name: "n" }] };
	return { rows: [], fields: [] };
};

/** A statement a connection stops at until the test lets it through. */
type Gate = {
	/** Resolves once the connection has reached the held statement. */
	atHold: Promise<void>;
	release: () => void;
	held: Promise<void>;
	reached: () => void;
};

const gate = (): Gate => {
	let reached = (): void => {};
	const atHold = new Promise<void>((done) => {
		reached = done;
	});
	let release = (): void => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	return {
		atHold,
		held,
		reached: (): void => reached(),
		release: (): void => release(),
	};
};

/**
 * The instant a run stops being cancellable — between its last statement and
 * its commit — cannot be aimed at from outside: a cancel would have to land
 * inside a round trip whose duration is a guess. So the driver holds still
 * instead. This is a pg-pool-shaped fake that blocks on the statement the
 * test names and answers the console's own statements otherwise; the lane,
 * the run and the cancel path above it are the real ones.
 */
const consolePool = (hold: string) => {
	const only = gate();
	return {
		atHold: only.atHold,
		release: only.release,
		pool: {
			connect: async () => ({
				query: async ({ text }: PgQuery): Promise<DriverRows> => {
					if (text.startsWith(hold)) {
						only.reached();
						await only.held;
					}
					return answer(text);
				},
				release: (): void => {},
			}),
		},
	};
};

/**
 * The same fake with one gate per connection: the Nth checkout blocks at the
 * Nth named statement and is released on its own. Two runs can then be held at
 * different instants of their lives, which is what it takes to aim at a window
 * that opens between one run's statements and another's.
 */
const stagedPool = (holds: readonly string[]) => {
	const gates = holds.map(() => gate());
	let taken = 0;
	return {
		gates,
		/** How many connections the lane has taken from this pool. */
		checkouts: (): number => taken,
		pool: {
			connect: async () => {
				const mine = gates[taken];
				const hold = holds[taken];
				taken += 1;
				return {
					query: async ({ text }: PgQuery): Promise<DriverRows> => {
						if (mine !== undefined && hold !== undefined) {
							if (text.startsWith(hold)) {
								mine.reached();
								await mine.held;
							}
						}
						return answer(text);
					},
					release: (): void => {},
				};
			},
		},
	};
};

/**
 * A pool of exactly ONE connection — the smallest an app can own, and the
 * shape that makes the cancel path's hazard deterministic: anything else the
 * console asks for waits behind the run, and gets the run's own physical
 * connection the moment it is released.
 */
const soloPool = (hold: string) => {
	const only = gate();
	const sent: string[] = [];
	let busy = false;
	const waiting: Array<() => void> = [];
	let releases = 0;
	let handedBack = (): void => {};
	/** Resolves once a SECOND checkout has come and gone. */
	const settled = new Promise<void>((done) => {
		handedBack = done;
	});
	return {
		sent,
		settled,
		atHold: only.atHold,
		release: only.release,
		pool: {
			connect: async () => {
				if (busy) await new Promise<void>((go) => waiting.push(go));
				busy = true;
				return {
					query: async ({ text }: PgQuery): Promise<DriverRows> => {
						sent.push(text);
						if (text.startsWith(hold)) {
							only.reached();
							await only.held;
						}
						return answer(text);
					},
					release: (): void => {
						busy = false;
						releases += 1;
						if (releases > 1) handedBack();
						waiting.shift()?.();
					},
				};
			},
		},
	};
};

describe("studio sql console cancel window", () => {
	it("reports false for a cancel that lands once the run is committing", async () => {
		const driver = consolePool("commit");
		const lane = createDatabaseLane({ database: driver.pool, readOnly: true });
		try {
			const pending = lane.query({
				sql: "select 1 as n",
				runId: "run-commit01",
			});
			await driver.atHold;

			// The commit is already in flight, and a commit is not a thing to
			// cancel: the lane must not answer for a cancellation it cannot
			// deliver, whatever the transaction it would have stopped.
			expect(await lane.cancel("run-commit01")).toEqual({ cancelled: false });

			driver.release();
			const result = await pending;
			expect(result.statements[0]).toMatchObject({
				kind: "rows",
				rows: [[1]],
			});
		} finally {
			await lane.close();
		}
	});

	it("still cancels a run whose last statement has already answered", async () => {
		const driver = consolePool("fetch forward");
		const lane = createDatabaseLane({ database: driver.pool, readOnly: true });
		try {
			const pending = lane.query({
				sql: "select 1 as n",
				runId: "run-lastone1",
			});
			await driver.atHold;

			expect(await lane.cancel("run-lastone1")).toEqual({ cancelled: true });
			driver.release();

			// The statement answers anyway — a fake backend takes no signal —
			// so `true` is only honest because the run refuses to commit.
			expect((await rejection(() => pending)).code).toBe("cancelled");
		} finally {
			await lane.close();
		}
	});

	it("aborts a run that close() catches before its commit", async () => {
		const driver = consolePool("fetch forward");
		const lane = createDatabaseLane({ database: driver.pool, readOnly: true });
		const pending = lane.query({
			sql: "select 1 as n",
			runId: "run-closing1",
		});
		await driver.atHold;

		await lane.close();
		driver.release();

		expect((await rejection(() => pending)).code).toBe("cancelled");
	});
});

describe("studio sql console run ownership", () => {
	/**
	 * A run leaves the cancel map before its commit, so a second run may
	 * legitimately hold the same id while the first is still settling. The
	 * first run's `finally` must then delete nothing: the entry under that id
	 * is no longer its own, and taking it would leave a live run that
	 * `/cancel` answers `false` for and nothing can stop.
	 */
	it("does not take a second run's cancel entry when the first settles", async () => {
		const driver = stagedPool(["commit", "fetch forward"]);
		const lane = createDatabaseLane({ database: driver.pool, readOnly: true });
		try {
			const first = lane.query({ sql: "select 1 as n", runId: "run-sameid01" });
			await driver.gates[0]?.atHold;

			const second = lane.query({
				sql: "select 1 as n",
				runId: "run-sameid01",
			});
			await driver.gates[1]?.atHold;

			driver.gates[0]?.release();
			await first;

			expect(await lane.cancel("run-sameid01")).toEqual({ cancelled: true });
			driver.gates[1]?.release();
			expect((await rejection(() => second)).code).toBe("cancelled");
		} finally {
			await lane.close();
		}
	});

	it("refuses a run past the in-flight cap instead of pinning a connection", async () => {
		const driver = stagedPool(
			Array.from({ length: QUERY_RUNS_MAX + 1 }, () => "fetch forward"),
		);
		const lane = createDatabaseLane({ database: driver.pool, readOnly: true });
		try {
			const held = Array.from({ length: QUERY_RUNS_MAX }, (_, index) =>
				lane.query({ sql: "select 1 as n", runId: `run-inflight${index}` }),
			);
			for (const pending of driver.gates.slice(0, QUERY_RUNS_MAX)) {
				await pending.atHold;
			}

			const refused = await rejection(() =>
				lane.query({ sql: "select 1 as n", runId: "run-overcap1" }),
			);
			expect(refused.code).toBe("invalid_query");
			expect(refused.message).toContain(`${QUERY_RUNS_MAX}`);
			// Refused before it reached the driver: the point of the cap is the
			// connection it does not take from the app.
			expect(driver.checkouts()).toBe(QUERY_RUNS_MAX);

			for (const open of driver.gates) open.release();
			await Promise.all(held);

			// The cap is a ceiling on runs in flight, not a quota for the day.
			await lane.query({ sql: "select 1 as n", runId: "run-afterall" });
		} finally {
			await lane.close();
		}
	});

	/**
	 * `pid` names a physical connection, not a run. A cancel that has to wait
	 * for a connection of its own can therefore be handed the very backend the
	 * run has meanwhile released — the app's again by then, or on a pool of one
	 * the cancel's own. Either way the signal must not be sent.
	 */
	it("never signals a backend the run has already handed back", async () => {
		const driver = soloPool("fetch forward");
		const lane = createDatabaseLane({ database: driver.pool, readOnly: true });
		try {
			const pending = lane.query({
				sql: "select 1 as n",
				runId: "run-solo0001",
			});
			await driver.atHold;

			// Cancel while the run is genuinely cancellable: the answer is
			// honest, and the run does reject. What must not happen is the
			// signal landing after the connection is gone.
			expect(await lane.cancel("run-solo0001")).toEqual({ cancelled: true });

			driver.release();
			expect((await rejection(() => pending)).code).toBe("cancelled");

			// The cancel was queued behind the run for the only connection the
			// pool has; this is it arriving, one checkout later.
			await driver.settled;
			expect(driver.sent).not.toContain("select pg_cancel_backend($1)");
		} finally {
			await lane.close();
		}
	});

	it("refuses a run on a connection that arrives inside another transaction", async () => {
		const sent: string[] = [];
		const leaked = {
			connect: async () => ({
				query: async ({ text }: PgQuery): Promise<DriverRows> => {
					sent.push(text);
					// What postgres answers on a connection whose transaction was
					// open before this statement: the statement did not start
					// it, so the two timestamps differ.
					return text.startsWith("select pg_backend_pid")
						? {
								rows: [{ pid: 4242, own: false }],
								fields: [{ name: "pid" }, { name: "own" }],
							}
						: { rows: [], fields: [] };
				},
				release: (): void => {},
			}),
		};
		const lane = createDatabaseLane({ database: leaked, readOnly: true });
		try {
			const error = await rejection(() =>
				lane.query({ sql: "select 1 as n", runId: "run-unfenced" }),
			);

			expect(error.code).toBe("query_failed");
			expect(error.message).toContain(
				"inside a transaction the lane did not open",
			);
			// The probe and nothing else. Not the caller's statements, not a
			// `begin` whose read-only option would land on the app's own
			// transaction, and neither of the two ways to end one: the work in
			// there is not the lane's to commit or to discard.
			expect(sent).toEqual([
				"select pg_backend_pid() as pid, (transaction_timestamp() = statement_timestamp()) as own",
			]);
		} finally {
			await lane.close();
		}
	});
});

/** A plan chain `depth` nodes long, as `FORMAT JSON` would write it. */
const nestedPlan = (depth: number): Record<string, unknown> => {
	let node: Record<string, unknown> = { "Node Type": "Seq Scan" };
	for (let level = 1; level < depth; level += 1) {
		node = { "Node Type": "Nested Loop", Plans: [node] };
	}
	return node;
};

/** A driver that answers every EXPLAIN with the plan cell it was given. */
const explainPool = (plan: unknown) => ({
	connect: async () => ({
		query: async ({ text }: PgQuery): Promise<DriverRows> =>
			text.startsWith("explain")
				? { rows: [{ "QUERY PLAN": plan }], fields: [{ name: "QUERY PLAN" }] }
				: answer(text),
		release: (): void => {},
	}),
});

describe("studio sql console explain depth cap", () => {
	it("refuses a plan nested past what it reads, instead of dumping it", async () => {
		const lane = createDatabaseLane({
			database: explainPool([{ Plan: nestedPlan(300) }]),
			readOnly: true,
		});
		try {
			const error = await rejection(() =>
				lane.query({
					sql: "explain (format json) select 1",
					runId: "run-toodeep1",
				}),
			);

			// The refusal itself, not the plan it refuses: a downgrade here
			// would answer with the whole unreadable plan in one grid cell.
			expect(error.code).toBe("query_failed");
			expect(error.message).toContain("nests deeper than the console reads");
			expect(error.statement).toEqual({ index: 0, startLine: 1, endLine: 1 });
		} finally {
			await lane.close();
		}
	});
});

describe.skipIf(skip !== null)("studio sql console (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let executor: SqlExecutor;

	beforeAll(async () => {
		kit = await createTestDatabase();
		await kit.pool.query(`create table console_notes (
			id bigint generated always as identity primary key,
			title text not null
		)`);
		await kit.pool.query(
			"insert into console_notes (title) select 'n' || g from generate_series(1, 20) g",
		);
		executor = resolveSqlExecutor(kit.pool);
	}, 180_000);

	afterAll(async () => {
		await executor.close?.();
		await kit?.teardown();
	});

	const run = (overrides: Partial<QueryRequest>, signal?: AbortSignal) =>
		runQuery({
			executor,
			request: { sql: "select 1", runId: "run-abcdef12", ...overrides },
			signal: signal ?? new AbortController().signal,
		});

	/**
	 * Block until the run's own backend is executing the cursor fetch. Each
	 * round trip to `pg_stat_activity` is the pacing, so nothing here guesses
	 * at a duration: the condition the cancel needs is the thing awaited.
	 */
	const fetchInFlight = async (): Promise<void> => {
		for (let attempt = 0; attempt < 500; attempt++) {
			const active = await kit.pool.query<{ n: number }>(
				`select count(*)::int as n from pg_stat_activity
				 where state = 'active' and query like 'fetch forward%'`,
			);
			if ((active.rows[0]?.n ?? 0) > 0) return;
		}
		throw new Error("the console's fetch never reached the server");
	};

	it("runs a two-statement document in one read-only transaction", async () => {
		const result = await run({
			sql: "select count(*)::int as total from console_notes;\nselect title from console_notes order by id limit 2",
		});

		expect(result.statements).toHaveLength(2);
		expect(result.statements[0]).toMatchObject({
			index: 0,
			kind: "rows",
			columns: ["total"],
			rows: [[20]],
			truncated: false,
		});
		expect(result.statements[1]).toMatchObject({
			index: 1,
			columns: ["title"],
			rows: [["n1"], ["n2"]],
		});
		expect(result.totalMs).toBeGreaterThanOrEqual(0);

		// The budget left with the transaction: the next checkout is clean.
		const after = await kit.pool.query("show statement_timeout");
		expect(after.rows[0]?.statement_timeout).toBe("0");
	});

	it("keeps both values of two output columns that share a name", async () => {
		const result = await run({ sql: "select 1 as id, 2 as id, 'a' as name" });

		// Positional, not keyed by name: a row object would hold one `id`, and
		// both grid columns would show the second one's value.
		expect(result.statements[0]).toMatchObject({
			columns: ["id", "id", "name"],
			rows: [[1, 2, "a"]],
		});
	});

	it("caps rows at the requested limit and marks the page truncated", async () => {
		const result = await run({
			sql: "select id from console_notes order by id",
			rowLimit: 5,
		});

		expect(result.statements[0]).toMatchObject({
			rowCount: 5,
			truncated: true,
			// Which cap bit, because the reader's next move differs: a smaller
			// limit answers this one, a narrower projection answers `bytes`.
			truncatedBy: "rows",
		});
		expect(result.statements[0]?.rows).toHaveLength(5);
	});

	it("previews a write before running it, and postgres refuses one anyway", async () => {
		const refused = await rejection(() =>
			run({ sql: "select 1;\nupdate console_notes set title = 'x'" }),
		);
		expect(refused.code).toBe("confirmation_required");
		expect(refused.statement).toEqual({ index: 1, startLine: 2, endLine: 2 });
		expect(refused.preview?.statements).toEqual([
			{
				index: 1,
				kind: "update",
				tables: ["console_notes"],
				sql: "update console_notes set title = 'x'",
			},
		]);
		expect(refused.preview?.token).toMatch(/^[0-9a-f]{32}$/);

		// The fence the refusal is only a message for: bypass the classifier
		// entirely and postgres still refuses, with 25006.
		const fenced = await rejection(() =>
			executor.session(async (statement) => {
				await statement("begin read only", []);
				return statement("update console_notes set title = 'x'", []);
			}),
		);
		expect(fenced.code).toBe("query_failed");
		expect(fenced.message).toContain("read-only transaction");

		// And nothing changed.
		const rows = await kit.pool.query(
			"select count(*)::int as n from console_notes where title = 'x'",
		);
		expect(rows.rows[0]?.n).toBe(0);
	});

	it("reports a blown statement timeout as timeout", async () => {
		const error = await rejection(() =>
			run({ sql: "select pg_sleep(5)", timeoutMs: 150 }),
		);

		expect(error.code).toBe("timeout");
		expect(error.statement).toEqual({ index: 0, startLine: 1, endLine: 1 });
	});

	it("cancels a running statement through pg_cancel_backend", async () => {
		const controller = new AbortController();
		// Long enough that only the cancel can end it inside the budget.
		const pending = run(
			{ sql: "select pg_sleep(20)", timeoutMs: 30_000 },
			controller.signal,
		);
		// The awaited condition itself, not a guessed delay: the cancel only
		// means anything once the server is executing the run's fetch.
		await fetchInFlight();
		controller.abort();

		const error = await rejection(() => pending);
		expect(error.code).toBe("cancelled");

		// The connection went back to the pool usable, which is the whole
		// reason the cancel is a signal and not a destroyed client.
		const after = await executor.query<{ ok: number }>("select 1 as ok", []);
		expect(after.rows[0]?.ok).toBe(1);
	});

	it("turns a real EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) into a tree", async () => {
		const result = await run({
			sql: "explain (analyze, buffers, format json) select count(*) from console_notes",
		});

		const statement = result.statements[0];
		expect(statement).toMatchObject({
			kind: "explain",
			columns: ["plan"],
			truncated: false,
		});

		const nodes = z.array(explainNodeSchema).parse(statement?.rows[0]?.[0]);
		expect(nodes).toHaveLength(1);
		// ANALYZE ran, so the measured fields are populated, and the tree
		// reaches the scan under the aggregate.
		expect(nodes[0]?.label).toContain("Aggregate");
		expect(nodes[0]?.actualMs).not.toBeNull();
		expect(nodes[0]?.rowsActual).toBe(1);
		expect(nodes[0]?.detail.join("\n")).toContain("Execution Time:");
		expect(nodes[0]?.children[0]?.label).toContain("console_notes");
	});

	it("falls back to the text plan when EXPLAIN is not asked for json", async () => {
		const result = await run({ sql: "explain select 1" });

		// No json plan to normalize, so the statement reports the driver's own
		// rows and the UI renders them as an ordinary grid.
		expect(result.statements[0]?.kind).toBe("rows");
		expect(result.statements[0]?.columns).toEqual(["QUERY PLAN"]);
	});

	/**
	 * A plan past the cap is reachable from a document the wire accepts: 300
	 * nested scalar subqueries are ~15.5k characters against a 100k limit, and
	 * postgres answers them with a 601-level plan — two nodes per level, an
	 * InitPlan and the subquery scan that reads it. `offset 0` on each level is
	 * what stops the planner flattening them back into one `Result`.
	 */
	it("refuses a real plan nested past the depth it reads", async () => {
		let nested = "select 1 as c";
		for (let level = 0; level < 300; level += 1) {
			nested = `select (select c from (${nested} offset 0) t${level} limit 1) as c`;
		}

		const error = await rejection(() =>
			run({ sql: `explain (format json) ${nested}`, timeoutMs: 30_000 }),
		);

		// The message, not just the code: a depth refusal is wire-identical to
		// any other statement failure — `query_failed` with a location — so a
		// test that pinned the code alone would pass for a lane that had
		// started refusing every EXPLAIN. The tree test above is the control
		// for that. What this rules out is the old answer: HTTP 200 carrying
		// the raw plan object as a single grid cell.
		expect(error.code).toBe("query_failed");
		expect(error.message).toContain("nests deeper than the console reads");
		expect(error.statement).toEqual({ index: 0, startLine: 1, endLine: 1 });
	});

	/**
	 * The `runId` -> run map is what makes `/cancel` addressable, and its whole
	 * safety property is that an entry never outlives its run: postgres reuses
	 * backend pids, so a late click against a stale entry would signal whatever
	 * query holds that pid now — in the developer's own database.
	 */
	it("routes a cancel to the run that owns the id, and to nothing else", async () => {
		const lane = createDatabaseLane({ database: kit.pool, readOnly: true });
		try {
			expect(await lane.cancel("run-nobody01")).toEqual({ cancelled: false });

			const pending = lane.query({
				sql: "select pg_sleep(20)",
				runId: "run-live0001",
				timeoutMs: 30_000,
			});
			await fetchInFlight();

			// A second run under a live id is refused before it reaches postgres,
			// so one id never names two backends.
			const clash = await rejection(() =>
				lane.query({ sql: "select 1", runId: "run-live0001" }),
			);
			expect(clash.code).toBe("invalid_query");

			expect(await lane.cancel("run-live0001")).toEqual({ cancelled: true });
			expect((await rejection(() => pending)).code).toBe("cancelled");

			// The run took itself out of the map as it ended: the same click one
			// moment later cancels nothing at all.
			expect(await lane.cancel("run-live0001")).toEqual({ cancelled: false });
		} finally {
			await lane.close();
		}
	});

	/**
	 * The per-statement budget is not a bound on the run: ten statements at
	 * the ceiling is five minutes of one of the app's connections. The run's
	 * own budget is expressed through the same `statement_timeout`, so the
	 * server is still the thing that enforces it.
	 */
	it("ends a run at the run budget, whatever its statements asked for", async () => {
		const error = await rejection(() =>
			runQuery({
				executor,
				request: {
					sql: "select pg_sleep(30)",
					runId: "run-runbudget",
					timeoutMs: 30_000,
				},
				signal: new AbortController().signal,
				runTimeoutMs: 400,
			}),
		);

		expect(error.code).toBe("timeout");
		// Named as the run's, not the statement's: the reader's `timeoutMs` is
		// not the number that stopped this.
		expect(error.message).toContain("passed its 400 ms budget");
		expect(error.statement).toEqual({ index: 0, startLine: 1, endLine: 1 });

		// And the connection came back usable, like any other rollback.
		const after = await executor.query<{ ok: number }>("select 1 as ok", []);
		expect(after.rows[0]?.ok).toBe(1);
	});

	/**
	 * The row cap counts rows. A postgres value may be 1 GB, so 500 of them is
	 * not a bound on anything: `encodeCell` base64s each one, and the connector
	 * then serializes the lot. This is that page, from a real driver with real
	 * `bytea` buffers.
	 */
	it("stops a page at the run's byte budget, not just at the row cap", async () => {
		const result = await run({
			sql: "select decode(repeat('00', 1000000), 'hex') as doc from generate_series(1, 20) g",
		});

		const statement = result.statements[0];
		expect(statement).toMatchObject({ truncated: true, truncatedBy: "bytes" });
		// Well inside the row cap, so nothing but the budget can have stopped
		// it — and something came back, so the budget is a cap and not a
		// refusal.
		expect(statement?.rowCount).toBeGreaterThan(0);
		expect(statement?.rowCount).toBeLessThan(20);

		// Each cell is a megabyte of bytes, base64'd: the page as a whole fits
		// the budget, which is the property the cap exists for.
		const encoded = JSON.stringify(statement?.rows).length;
		expect(encoded).toBeLessThanOrEqual(QUERY_BYTES_MAX);
	});

	it("spends one byte budget across the whole document", async () => {
		const fat =
			"select repeat('x', 1000000) as blob from generate_series(1, 20) g";
		const result = await run({ sql: `${fat};\n${fat}` });

		const first = result.statements[0];
		const second = result.statements[1];
		expect(first?.rowCount).toBeGreaterThan(0);
		// The budget is the run's, not the statement's: the first statement
		// spent it, so the second finds it spent. A per-statement cap would
		// have multiplied by the statement count instead of bounding anything.
		expect(second?.rowCount).toBeLessThan(first?.rowCount ?? 0);
		expect(second).toMatchObject({ truncated: true, truncatedBy: "bytes" });
	});

	/**
	 * node-postgres does not reset a connection on release, so an app that
	 * returns one without committing hands the lane its open transaction. What
	 * the lane must not do there is end it: the console would roll the app's
	 * work back, and the explorer's read path — which finishes with `commit` —
	 * would commit it.
	 *
	 * The two checks that look like they would catch this are both measured
	 * here rather than assumed, because both of them fail:
	 * `begin read only` applies its read-only option to the transaction that is
	 * already open (so asserting the fence passes in exactly the case it is
	 * meant to catch), and a backend xid only exists once that transaction has
	 * written.
	 */
	it("refuses on a leaked transaction, and leaves the app's work alone", async () => {
		const client = await kit.pool.connect();
		try {
			await client.query("begin");
			await client.query("create temp table leaked_probe (n int)");
			await client.query("insert into leaked_probe values (1)");

			// The prescribed fence assertion, and why it is not the one shipped:
			// postgres warns about the nested `begin` and then applies its
			// options anyway, so the session reads as read-only while the
			// transaction is still the app's.
			await client.query("begin read only");
			const fence = await client.query<{ fence: string; own: boolean }>(
				`select current_setting('transaction_read_only') as fence,
				        (transaction_timestamp() = statement_timestamp()) as own`,
			);
			expect(fence.rows[0]?.fence).toBe("on");
			// The discriminator that does hold: this statement did not start the
			// transaction it is running in.
			expect(fence.rows[0]?.own).toBe(false);

			const leaked = resolveSqlExecutor({
				connect: async () => ({
					query: (query: PgQuery) =>
						client.query({ ...query, values: [...query.values] }),
					release: (): void => {},
				}),
			});

			const consoleRun = await rejection(() =>
				runQuery({
					executor: leaked,
					request: { sql: "select 1 as n", runId: "run-leaked001" },
					signal: new AbortController().signal,
				}),
			);
			expect(consoleRun.code).toBe("query_failed");
			expect(consoleRun.message).toContain(
				"inside a transaction the lane did not open",
			);

			// The explorer's read path is the worse of the two: it ends in
			// `commit`, so on an inherited transaction it would commit the app's
			// uncommitted work rather than merely read inside it.
			const explorerRead = await rejection(() =>
				leaked.query("select 1 as ok", []),
			);
			expect(explorerRead.code).toBe("query_failed");
			expect(explorerRead.message).toContain(
				"inside a transaction the lane did not open",
			);

			// Neither committed nor rolled back: the temp table and its row are
			// still here, inside the transaction the app left open. A `commit`
			// would have ended it; a `rollback` would have taken the row.
			const survived = await client.query<{ n: number }>(
				"select count(*)::int as n from leaked_probe",
			);
			expect(survived.rows[0]?.n).toBe(1);
			const still = await client.query<{ own: boolean }>(
				"select (transaction_timestamp() = statement_timestamp()) as own",
			);
			expect(still.rows[0]?.own).toBe(false);
		} finally {
			await client.query("rollback").catch(() => undefined);
			client.release();
		}
	});

	/**
	 * The other half of the discriminator, and the case an xid probe cannot
	 * see: a transaction that is open but has never written. The explorer's
	 * `commit` would end it just the same.
	 */
	it("refuses on an open transaction that has not written", async () => {
		const client = await kit.pool.connect();
		try {
			await client.query("begin");
			await client.query("select 1");

			// No write, so no xid: the cheaper probe would have called this
			// connection clean.
			const xid = await client.query<{ assigned: boolean }>(
				`select (select backend_xid is not null from pg_stat_activity
				         where pid = pg_backend_pid()) as assigned`,
			);
			expect(xid.rows[0]?.assigned).toBe(false);

			const leaked = resolveSqlExecutor({
				connect: async () => ({
					query: (query: PgQuery) =>
						client.query({ ...query, values: [...query.values] }),
					release: (): void => {},
				}),
			});

			const explorerRead = await rejection(() =>
				leaked.query("select 1 as ok", []),
			);
			expect(explorerRead.code).toBe("query_failed");
			expect(explorerRead.message).toContain(
				"inside a transaction the lane did not open",
			);

			// Still inside it: the app's next statement belongs to the same
			// transaction it thinks it is in.
			const still = await client.query<{ own: boolean }>(
				"select (transaction_timestamp() = statement_timestamp()) as own",
			);
			expect(still.rows[0]?.own).toBe(false);
		} finally {
			await client.query("rollback").catch(() => undefined);
			client.release();
		}
	});

	/**
	 * Postgres' grammar is `with_clause select_clause`, and a `select_clause`
	 * may be `select_with_parens`: the statement a WITH list is attached to can
	 * BE a parenthesized group. The classifier walked past one as if it were a
	 * SEARCH/CYCLE clause and then ran out of statement, refusing a read the
	 * server runs — a false refusal, which is the failure mode this classifier
	 * exists to avoid.
	 */
	it("runs a WITH whose main statement is parenthesized", async () => {
		const parenthesized = [
			"with a as (select 1) (select 2 as n)",
			"with a as (select 1) (select 1 as n) union (select 2)",
		];

		for (const sql of parenthesized) {
			expect(classifyStatement(sql)).toBe("rows");
			const result = await run({ sql });
			expect(result.statements[0]?.kind).toBe("rows");
			expect(result.statements[0]?.rowCount).toBeGreaterThan(0);
		}

		// The conservative direction is unchanged: what follows the group is
		// still the statement's, so a locking read is refused exactly as it was
		// before, and a group whose interior writes stays a write.
		expect(
			classifyStatement("with a as (select 1) (select 2) for update"),
		).toBe("write");
		expect(
			classifyStatement("with a as (select 1) (delete from t returning *)"),
		).toBe("write");
	});
});
/**
 * The confirmed-write protocol against real PostgreSQL: what a token
 * spends, what a document keeps when it dies between two autocommitted
 * writes, and what a moved schema refuses. The fake-driver tests pin what
 * the lane SENDS; only a server can pin the command tag's count, a unique
 * constraint's refusal, a row lock to cancel against, and a hash that
 * moved between preview and confirm.
 */
describe.skipIf(skip !== null)(
	"studio sql console confirmed writes (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let executor: SqlExecutor;

		beforeAll(async () => {
			kit = await createTestDatabase();
			await kit.pool.query(`create table dml_notes (
				id bigint generated always as identity primary key,
				title text not null,
				body text
			)`);
			// What a document's second write can trip over honestly: a rename
			// onto a title another row already holds.
			await kit.pool.query(
				"create unique index dml_notes_title_idx on dml_notes (title)",
			);
			executor = resolveSqlExecutor(kit.pool);
		}, 180_000);

		afterAll(async () => {
			await executor.close?.();
			await kit?.teardown();
		});

		/** The three rows every test names, so each one stands alone. */
		const seed = async (): Promise<void> => {
			await kit.pool.query("truncate table dml_notes restart identity");
			await kit.pool.query(
				"insert into dml_notes (title, body) values ('alpha', 'first'), ('bravo', 'second'), ('charlie', 'third')",
			);
		};

		const run = (overrides: Partial<QueryRequest>, signal?: AbortSignal) =>
			runQuery({
				executor,
				request: { sql: "select 1", runId: "run-abcdef12", ...overrides },
				signal: signal ?? new AbortController().signal,
			});

		/**
		 * Block until the run's backend holds the second write waiting on the
		 * gate's row lock. The round trips to `pg_stat_activity` are the
		 * pacing, like the reads' `fetchInFlight`: the condition the cancel
		 * needs is the thing awaited, never a guessed delay.
		 */
		const writeWaiting = async (): Promise<void> => {
			for (let attempt = 0; attempt < 500; attempt++) {
				const waiting = await kit.pool.query<{ n: number }>(
					`select count(*)::int as n from pg_stat_activity
					 where state = 'active' and wait_event_type = 'Lock'
					   and query like 'update dml_notes set title = ''charlie-stopped''%'`,
				);
				if ((waiting.rows[0]?.n ?? 0) > 0) return;
			}
			throw new Error("the second write never reached the row lock");
		};

		it("applies a confirmed update alone and returns its RETURNING row", async () => {
			await seed();
			const sql =
				"update dml_notes set title = 'alpha-renamed' where id = 1 returning *";
			const preview = await rejection(() => run({ sql }));
			expect(preview.code).toBe("confirmation_required");
			const token = preview.preview?.token ?? "";

			const result = await run({ sql, confirmationToken: token });

			// The command tag is the write's fact; the RETURNING row is an
			// ordinary row, encoded exactly like a read's.
			expect(result.statements).toHaveLength(1);
			expect(result.statements[0]).toMatchObject({
				index: 0,
				kind: "write",
				write: { kind: "update", tables: ["dml_notes"], applied: 1 },
				columns: ["id", "title", "body"],
				rowCount: 1,
				truncated: false,
			});
			expect(result.statements[0]?.rows[0]).toEqual([
				"1",
				"alpha-renamed",
				"first",
			]);

			// Alone means alone: no other row moved.
			const titles = await kit.pool.query<{ title: string }>(
				"select title from dml_notes order by id",
			);
			expect(titles.rows.map((row) => row.title)).toEqual([
				"alpha-renamed",
				"bravo",
				"charlie",
			]);

			// A write has no transaction to revert its budget with, so the
			// reset must have run before the connection went back.
			const after = await kit.pool.query("show statement_timeout");
			expect(after.rows[0]?.statement_timeout).toBe("0");
		});

		it("keeps the first write applied when the second trips a constraint", async () => {
			await seed();
			const sql = [
				"update dml_notes set title = 'bravo-renamed' where id = 2",
				// Row 1 holds 'alpha', so this rename cannot apply.
				"update dml_notes set title = 'alpha' where id = 3",
			].join(";\n");
			const preview = await rejection(() => run({ sql }));
			expect(preview.code).toBe("confirmation_required");

			const error = await rejection(() =>
				run({ sql, confirmationToken: preview.preview?.token ?? "" }),
			);

			// Per-statement autocommit: the failure names the second write,
			// and the error carries the first's result — nothing rolled it
			// back, because it never shared a transaction with the failure.
			expect(error.code).toBe("query_failed");
			expect(error.message).toContain("statement 2 of 2 failed");
			expect(error.message).toContain("duplicate key");
			expect(error.statement).toEqual({ index: 1, startLine: 2, endLine: 2 });
			expect(error.statements).toHaveLength(1);
			expect(error.statements?.[0]).toMatchObject({
				index: 0,
				kind: "write",
				write: { kind: "update", tables: ["dml_notes"], applied: 1 },
			});

			const titles = await kit.pool.query<{ title: string }>(
				"select title from dml_notes order by id",
			);
			expect(titles.rows.map((row) => row.title)).toEqual([
				"alpha",
				"bravo-renamed",
				"charlie",
			]);
		});

		it("cancels between two writes, keeping what already applied", async () => {
			await seed();
			// The gate a cancel can be aimed at: this transaction holds row
			// 3's lock, so the second write parks on it instead of finishing.
			// Both writes are fast on their own — no pg_sleep anywhere.
			const gate = await kit.pool.connect();
			try {
				await gate.query("begin");
				await gate.query("select id from dml_notes where id = 3 for update");

				const sql = [
					"update dml_notes set title = 'bravo-stopped' where id = 2",
					"update dml_notes set title = 'charlie-stopped' where id = 3",
				].join(";\n");
				const preview = await rejection(() => run({ sql }));
				expect(preview.code).toBe("confirmation_required");

				const controller = new AbortController();
				const pending = run(
					{
						sql,
						confirmationToken: preview.preview?.token ?? "",
						timeoutMs: 30_000,
					},
					controller.signal,
				);
				await writeWaiting();
				controller.abort();

				const error = await rejection(() => pending);
				expect(error.code).toBe("cancelled");
				expect(error.message).toContain(
					"the run was cancelled during statement 2 of 2.",
				);
				expect(error.statement).toEqual({
					index: 1,
					startLine: 2,
					endLine: 2,
				});
				// The partial array names where it stopped: after write 1,
				// inside write 2.
				expect(error.statements).toHaveLength(1);
				expect(error.statements?.[0]).toMatchObject({
					index: 0,
					kind: "write",
					write: { kind: "update", tables: ["dml_notes"], applied: 1 },
				});
			} finally {
				await gate.query("rollback").catch(() => undefined);
				gate.release();
			}

			// The first write stayed applied and the parked one applied
			// nothing: a cancel stops the document at a boundary instead of
			// unwinding it.
			const titles = await kit.pool.query<{ title: string }>(
				"select title from dml_notes order by id",
			);
			expect(titles.rows.map((row) => row.title)).toEqual([
				"alpha",
				"bravo-stopped",
				"charlie",
			]);

			// The run's connection went back to the pool usable, which is
			// the whole reason a cancel is a signal and not a broken client.
			const after = await executor.query<{ ok: number }>("select 1 as ok", []);
			expect(after.rows[0]?.ok).toBe(1);
		});

		it("refuses a confirmation after the served schema moved, and spends the token", async () => {
			await seed();
			const lane = createDatabaseLane({ database: kit.pool, readOnly: false });
			try {
				// The hash a token binds to is the lane's SERVED one, so a
				// schema must have been captured before the preview.
				await lane.schema();
				const sql = "update dml_notes set title = 'alpha-drifted' where id = 1";
				const preview = await rejection(() =>
					lane.query({ sql, runId: "run-drift0001" }),
				);
				expect(preview.code).toBe("confirmation_required");
				const token = preview.preview?.token ?? "";

				// A schema change only: the rows the tests write never move
				// this hash, which is what keeps the refusal below a schema
				// fact rather than a data one.
				await kit.pool.query("create table drift_canary (n int)");
				await lane.refresh();

				const drift = await rejection(() =>
					lane.query({
						sql,
						runId: "run-drift0002",
						confirmationToken: token,
					}),
				);
				expect(drift.code).toBe("schema_drift");
				expect(drift.message).toContain(
					"the schema changed since this write was previewed",
				);
				expect(drift.statement).toEqual({
					index: 0,
					startLine: 1,
					endLine: 1,
				});

				// Refused before anything executed, not rolled back after.
				const titles = await kit.pool.query<{ title: string }>(
					"select title from dml_notes order by id",
				);
				expect(titles.rows.map((row) => row.title)).toEqual([
					"alpha",
					"bravo",
					"charlie",
				]);

				// The token died with the refusal. A second attempt with it is
				// an unknown token, and the lane answers that with the
				// document's next preview — never by repeating a verdict it
				// already gave.
				const again = await rejection(() =>
					lane.query({
						sql,
						runId: "run-drift0003",
						confirmationToken: token,
					}),
				);
				expect(again.code).toBe("confirmation_required");
				expect(again.preview?.token).toMatch(/^[0-9a-f]{32}$/);
				expect(again.preview?.token).not.toBe(token);
			} finally {
				// The canary must not outlive the test: a later lane would
				// otherwise capture a schema that already moved.
				await kit.pool.query("drop table if exists drift_canary");
				await lane.close();
			}
		});
	},
);
