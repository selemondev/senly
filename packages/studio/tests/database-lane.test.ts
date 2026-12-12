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
import { verifyConsoleReadOnly } from "./support/console-read-only";

const skip = integrationUnavailableReason();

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

const rejection = async <T>(
	run: () => Promise<T>,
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
	let unanalyzed: SchemaSnapshot;

	beforeAll(async () => {
		kit = await createTestDatabase();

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
			database: kit.stockPool(),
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

	it("protects billing and application tables on a writable Studio connector", async () => {
		await verifyConsoleReadOnly(kit.stockPool(), "app_notes");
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
			unique: false,
		});
		expect(customers.indexes.map((index) => index.name)).not.toContain(
			"customers_pkey",
		);

		expect(columnOf(customers, "email")).toMatchObject({
			dataType: "character varying",
			nullable: false,
			maxLength: 255,
			isUnique: false,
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

		expect(page.columns).toEqual([
			"id",
			"title",
			"body",
			"score",
			"tags",
			"payload",
			"created_at",
		]);
		expect(cells(page, "id")[0]).toBe("1");
		expect(cells(page, "score")[0]).toBe("10.50");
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
		const executor = resolveSqlExecutor(kit.stockPool());
		const error = await rejection(() =>
			executor.query(
				"insert into app_notes (title, score) values ('injected', 1)",
				[],
			),
		);

		expect(error.code).toBe("query_failed");
		expect(error.message).toContain("read-only transaction");
		expect(error.message).not.toContain("\n");
		const after = await lane.count({
			table: "app_notes",
			schema: "public",
			filters: [],
		});
		expect(after.count).toBe(NOTES.length);
	});

	it("maps a cancelled statement to the timeout code", async () => {
		const executor = resolveSqlExecutor(kit.stockPool(), 50);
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

	it("recognises a mysql2 pool and reports unsupported_dialect for junk", () => {
		expect(
			resolveSqlExecutor({ getConnection: async () => ({}) }).dialect,
		).toBe("mysql");
		expect(() => resolveSqlExecutor({ nothing: true })).toThrow(
			/could not recognize/,
		);
	});
});

type PlanNode = {
	"Node Type": string;
	Plans?: PlanNode[];
};

type ExplainDocument = { Plan: PlanNode }[];

type DriverRow =
	| { pid: number; own: boolean }
	| { n: number }
	| { "QUERY PLAN": ExplainDocument };

type DriverRows = {
	rows: DriverRow[];
	fields: { name: string }[];
};

type PgQuery = { text: string; values: readonly unknown[]; rowMode?: "array" };

const answer = (text: string): DriverRows => {
	if (text === "select 1; select 2") {
		throw Object.assign(
			new Error("cannot insert multiple commands into a prepared statement"),
			{ code: "42601" },
		);
	}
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

type Gate = {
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

const stagedPool = (holds: readonly string[]) => {
	const gates = holds.map(() => gate());
	let taken = 0;
	return {
		gates,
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

const soloPool = (hold: string) => {
	const only = gate();
	const sent: string[] = [];
	let busy = false;
	const waiting: Array<() => void> = [];
	let releases = 0;
	let handedBack = (): void => {};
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
			expect(driver.checkouts()).toBe(QUERY_RUNS_MAX);

			for (const open of driver.gates) open.release();
			await Promise.all(held);

			await lane.query({ sql: "select 1 as n", runId: "run-afterall" });
		} finally {
			await lane.close();
		}
	});

	it("never signals a backend the run has already handed back", async () => {
		const driver = soloPool("fetch forward");
		const lane = createDatabaseLane({ database: driver.pool, readOnly: true });
		try {
			const pending = lane.query({
				sql: "select 1 as n",
				runId: "run-solo0001",
			});
			await driver.atHold;

			expect(await lane.cancel("run-solo0001")).toEqual({ cancelled: true });

			driver.release();
			expect((await rejection(() => pending)).code).toBe("cancelled");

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
			expect(sent).toEqual([
				"select pg_backend_pid() as pid, (transaction_timestamp() = statement_timestamp()) as own",
			]);
		} finally {
			await lane.close();
		}
	});
});

const nestedPlan = (depth: number): PlanNode => {
	let node: PlanNode = { "Node Type": "Seq Scan" };
	for (let level = 1; level < depth; level += 1) {
		node = { "Node Type": "Nested Loop", Plans: [node] };
	}
	return node;
};

const explainPool = (plan: ExplainDocument) => ({
	connect: async () => ({
		query: async ({ text }: PgQuery): Promise<DriverRows> =>
			text.startsWith("explain")
				? { rows: [{ "QUERY PLAN": plan }], fields: [{ name: "QUERY PLAN" }] }
				: answer(text),
		release: (): void => {},
	}),
});

describe("studio sql console single-command probe", () => {
	it("remembers nothing when the probe dies on a connection error, and runs once the next probe answers", async () => {
		let probes = 0;
		const pool = {
			connect: async () => ({
				query: async ({ text }: PgQuery): Promise<DriverRows> => {
					if (text === "select 1; select 2") {
						probes += 1;
						if (probes === 1) {
							throw Object.assign(
								new Error(
									"terminating connection due to administrator command",
								),
								{ code: "57P01" },
							);
						}
					}
					return answer(text);
				},
				release: (): void => {},
			}),
		};
		const lane = createDatabaseLane({ database: pool, readOnly: true });
		try {
			const first = await rejection(() =>
				lane.query({ sql: "select 1 as n", runId: "run-probe0001" }),
			);
			expect(first.code).toBe("query_failed");
			expect(first.message).toContain("terminating connection");

			const second = await lane.query({
				sql: "select 1 as n",
				runId: "run-probe0002",
			});
			expect(second.statements).toHaveLength(1);
			expect(probes).toBe(2);
		} finally {
			await lane.close();
		}
	});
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
		executor = resolveSqlExecutor(kit.stockPool());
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

		const after = await kit.pool.query("show statement_timeout");
		expect(after.rows[0]?.statement_timeout).toBe("0");
	});

	it("keeps both values of two output columns that share a name", async () => {
		const result = await run({ sql: "select 1 as id, 2 as id, 'a' as name" });

		expect(result.statements[0]).toMatchObject({
			columns: ["id", "id", "name"],
			rows: [[1, 2, "a"]],
		});
	});

	it("returns dates as calendar text typed date, not as shifted instants", async () => {
		const result = await run({
			sql: "select date '2025-12-25' as day, array[date '2025-12-25', null] as days, timestamp '2025-12-25 07:00' as naive, now() as instant",
		});

		expect(result.statements[0]).toMatchObject({
			columns: ["day", "days", "naive", "instant"],
			columnTypes: ["date", null, "timestamp", "timestamptz"],
		});
		expect(result.statements[0]?.rows[0]?.slice(0, 2)).toEqual([
			"2025-12-25",
			["2025-12-25", null],
		]);
	});

	it("caps rows at the requested limit and marks the page truncated", async () => {
		const result = await run({
			sql: "select id from console_notes order by id",
			rowLimit: 5,
		});

		expect(result.statements[0]).toMatchObject({
			rowCount: 5,
			truncated: true,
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

		const fenced = await rejection(() =>
			executor.session(async (statement) => {
				await statement("begin read only", []);
				return statement("update console_notes set title = 'x'", []);
			}),
		);
		expect(fenced.code).toBe("query_failed");
		expect(fenced.message).toContain("read-only transaction");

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
		const pending = run(
			{ sql: "select pg_sleep(20)", timeoutMs: 30_000 },
			controller.signal,
		);
		await fetchInFlight();
		controller.abort();

		const error = await rejection(() => pending);
		expect(error.code).toBe("cancelled");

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
		expect(nodes[0]?.label).toContain("Aggregate");
		expect(nodes[0]?.actualMs).not.toBeNull();
		expect(nodes[0]?.rowsActual).toBe(1);
		expect(nodes[0]?.detail.join("\n")).toContain("Execution Time:");
		expect(nodes[0]?.children[0]?.label).toContain("console_notes");
	});

	it("falls back to the text plan when EXPLAIN is not asked for json", async () => {
		const result = await run({ sql: "explain select 1" });

		expect(result.statements[0]?.kind).toBe("rows");
		expect(result.statements[0]?.columns).toEqual(["QUERY PLAN"]);
	});

	it("refuses a real plan nested past the depth it reads", async () => {
		let nested = "select 1 as c";
		for (let level = 0; level < 300; level += 1) {
			nested = `select (select c from (${nested} offset 0) t${level} limit 1) as c`;
		}

		const error = await rejection(() =>
			run({ sql: `explain (format json) ${nested}`, timeoutMs: 30_000 }),
		);

		expect(error.code).toBe("query_failed");
		expect(error.message).toContain("nests deeper than the console reads");
		expect(error.statement).toEqual({ index: 0, startLine: 1, endLine: 1 });
	});

	it("routes a cancel to the run that owns the id, and to nothing else", async () => {
		const lane = createDatabaseLane({
			database: kit.stockPool(),
			readOnly: true,
		});
		try {
			expect(await lane.cancel("run-nobody01")).toEqual({ cancelled: false });

			const pending = lane.query({
				sql: "select pg_sleep(20)",
				runId: "run-live0001",
				timeoutMs: 30_000,
			});
			await fetchInFlight();

			const clash = await rejection(() =>
				lane.query({ sql: "select 1", runId: "run-live0001" }),
			);
			expect(clash.code).toBe("invalid_query");

			expect(await lane.cancel("run-live0001")).toEqual({ cancelled: true });
			expect((await rejection(() => pending)).code).toBe("cancelled");

			expect(await lane.cancel("run-live0001")).toEqual({ cancelled: false });
		} finally {
			await lane.close();
		}
	});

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
		expect(error.message).toContain("passed its 400 ms budget");
		expect(error.statement).toEqual({ index: 0, startLine: 1, endLine: 1 });

		const after = await executor.query<{ ok: number }>("select 1 as ok", []);
		expect(after.rows[0]?.ok).toBe(1);
	});

	it("stops a page at the run's byte budget, not just at the row cap", async () => {
		const result = await run({
			sql: "select decode(repeat('00', 1000000), 'hex') as doc from generate_series(1, 20) g",
		});

		const statement = result.statements[0];
		expect(statement).toMatchObject({ truncated: true, truncatedBy: "bytes" });
		expect(statement?.rowCount).toBeGreaterThan(0);
		expect(statement?.rowCount).toBeLessThan(20);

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
		expect(second?.rowCount).toBeLessThan(first?.rowCount ?? 0);
		expect(second).toMatchObject({ truncated: true, truncatedBy: "bytes" });
	});

	it("refuses on a leaked transaction, and leaves the app's work alone", async () => {
		const client = await kit.pool.connect();
		try {
			await client.query("begin");
			await client.query("create temp table leaked_probe (n int)");
			await client.query("insert into leaked_probe values (1)");

			await client.query("begin read only");
			const fence = await client.query<{ fence: string; own: boolean }>(
				`select current_setting('transaction_read_only') as fence,
				        (transaction_timestamp() = statement_timestamp()) as own`,
			);
			expect(fence.rows[0]?.fence).toBe("on");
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

			const explorerRead = await rejection(() =>
				leaked.query("select 1 as ok", []),
			);
			expect(explorerRead.code).toBe("query_failed");
			expect(explorerRead.message).toContain(
				"inside a transaction the lane did not open",
			);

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

	it("refuses on an open transaction that has not written", async () => {
		const client = await kit.pool.connect();
		try {
			await client.query("begin");
			await client.query("select 1");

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

			const still = await client.query<{ own: boolean }>(
				"select (transaction_timestamp() = statement_timestamp()) as own",
			);
			expect(still.rows[0]?.own).toBe(false);
		} finally {
			await client.query("rollback").catch(() => undefined);
			client.release();
		}
	});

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

		expect(
			classifyStatement("with a as (select 1) (select 2) for update"),
		).toBe("write");
		expect(
			classifyStatement("with a as (select 1) (delete from t returning *)"),
		).toBe("write");
	});
});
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
			await kit.pool.query(
				"create unique index dml_notes_title_idx on dml_notes (title)",
			);
			executor = resolveSqlExecutor(kit.stockPool());
		}, 180_000);

		afterAll(async () => {
			await executor.close?.();
			await kit?.teardown();
		});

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

			const titles = await kit.pool.query<{ title: string }>(
				"select title from dml_notes order by id",
			);
			expect(titles.rows.map((row) => row.title)).toEqual([
				"alpha-renamed",
				"bravo",
				"charlie",
			]);

			const after = await kit.pool.query("show statement_timeout");
			expect(after.rows[0]?.statement_timeout).toBe("0");
		});

		it("keeps the first write applied when the second trips a constraint", async () => {
			await seed();
			const sql = [
				"update dml_notes set title = 'bravo-renamed' where id = 2",
				"update dml_notes set title = 'alpha' where id = 3",
			].join(";\n");
			const preview = await rejection(() => run({ sql }));
			expect(preview.code).toBe("confirmation_required");

			const error = await rejection(() =>
				run({ sql, confirmationToken: preview.preview?.token ?? "" }),
			);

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

			const titles = await kit.pool.query<{ title: string }>(
				"select title from dml_notes order by id",
			);
			expect(titles.rows.map((row) => row.title)).toEqual([
				"alpha",
				"bravo-stopped",
				"charlie",
			]);

			const after = await executor.query<{ ok: number }>("select 1 as ok", []);
			expect(after.rows[0]?.ok).toBe(1);
		});

		it("refuses a confirmation after the served schema moved, and spends the token", async () => {
			await seed();
			const lane = createDatabaseLane({
				database: kit.stockPool(),
				readOnly: false,
			});
			try {
				await lane.schema();
				const sql = "update dml_notes set title = 'alpha-drifted' where id = 1";
				const preview = await rejection(() =>
					lane.query({ sql, runId: "run-drift0001" }),
				);
				expect(preview.code).toBe("confirmation_required");
				const token = preview.preview?.token ?? "";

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

				const titles = await kit.pool.query<{ title: string }>(
					"select title from dml_notes order by id",
				);
				expect(titles.rows.map((row) => row.title)).toEqual([
					"alpha",
					"bravo",
					"charlie",
				]);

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
				await kit.pool.query("drop table if exists drift_canary");
				await lane.close();
			}
		});
	},
);
