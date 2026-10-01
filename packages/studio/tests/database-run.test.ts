/**
 * The console's statement layer: what one document splits into, and what each
 * statement is allowed to be.
 *
 * These are the cases a SQL console actually meets — a semicolon inside a
 * string, a `--` comment that mentions one, a dollar-quoted body, `$1`, CRLF
 * from a pasted file — and the line ranges the editor underlines with. None of
 * it needs a database, which is why it is proven here rather than behind the
 * Docker gate.
 */
import { describe, expect, it } from "vitest";

import {
	QUERY_BYTES_MAX,
	QUERY_ROWS_MAX,
	QUERY_SQL_MAX_CHARS,
	QUERY_STATEMENTS_MAX,
	QUERY_TIMEOUT_MS_DEFAULT,
	QUERY_TIMEOUT_MS_MAX,
	databaseErrorSchema,
	queryRequestSchema,
	statementResultSchema,
} from "../src/lanes/database/contract";
import type { QueryRequest, WriteKind } from "../src/lanes/database/contract";
import { StudioDatabaseError } from "../src/lanes/database/errors";
import type { SqlExecutor } from "../src/lanes/database/executor";
import {
	CONFIRMATIONS_MAX,
	CONFIRMATION_TTL_MS,
	classifyStatement,
	createConfirmation,
	dmlInfo,
	leadingKeyword,
	runQuery,
	splitStatements,
} from "../src/lanes/database/run";
import type { ConfirmationMap } from "../src/lanes/database/run";
const split = (sql: string): Array<[string, number, number]> =>
	splitStatements(sql).map((statement) => [
		statement.sql,
		statement.startLine,
		statement.endLine,
	]);

describe("console statement splitting", () => {
	it("splits on top-level semicolons and reports 1-based line ranges", () => {
		expect(split("select 1; select 2")).toEqual([
			["select 1", 1, 1],
			["select 2", 1, 1],
		]);

		expect(split("select\n  1\n;\nselect 2\n")).toEqual([
			["select\n  1", 1, 2],
			["select 2", 4, 4],
		]);

		// A leading comment belongs to the statement it introduces: the editor
		// underlines what the user sees as one unit.
		expect(split("-- first\nselect 1;\nselect 2")).toEqual([
			["-- first\nselect 1", 1, 2],
			["select 2", 3, 3],
		]);

		// Blank lines before a statement belong to no one: the range starts
		// where the text does.
		expect(split("\n\n  select 1")).toEqual([["select 1", 3, 3]]);
	});

	it("never splits inside a string, an identifier or a dollar-quoted block", () => {
		expect(split("select ';' as a; select 2")).toEqual([
			["select ';' as a", 1, 1],
			["select 2", 1, 1],
		]);
		expect(split('select 1 as "a;b"')).toEqual([['select 1 as "a;b"', 1, 1]]);
		expect(split("select 'it''s; fine'")).toEqual([
			["select 'it''s; fine'", 1, 1],
		]);
		// `E'…'` is an escape string, so the backslash escapes the quote and the
		// literal does not end until the second one.
		expect(split("select E'it\\'s; fine'")).toEqual([
			["select E'it\\'s; fine'", 1, 1],
		]);
		expect(split("select $$a;b$$")).toEqual([["select $$a;b$$", 1, 1]]);
		expect(split("select $tag$a;b$tag$ ; select 2")).toEqual([
			["select $tag$a;b$tag$", 1, 1],
			["select 2", 1, 1],
		]);
		expect(split("select $body$\nline;\n$body$ ; select 2")).toEqual([
			["select $body$\nline;\n$body$", 1, 3],
			["select 2", 3, 3],
		]);
		// `$1` is a bind parameter, not an opening tag: the rest of the document
		// must survive it.
		expect(split("select * from t where id = $1; select 2")).toEqual([
			["select * from t where id = $1", 1, 1],
			["select 2", 1, 1],
		]);
		// A dollar-quoted body is opaque to everything, including a different
		// tag inside it: only the matching tag closes it.
		expect(split("select $o$ a $i$ b; c $i$ d $o$; select 2")).toEqual([
			["select $o$ a $i$ b; c $i$ d $o$", 1, 1],
			["select 2", 1, 1],
		]);
		// The other half of the `E'…'` rule: with
		// `standard_conforming_strings = on` an ordinary string's backslash is
		// literal, so this literal ends at the second quote and the `;` after it
		// splits. Merging these two statements is how a well-meaning move to
		// C-style escaping would break silently.
		expect(split("select 'a\\'; select 2")).toEqual([
			["select 'a\\'", 1, 1],
			["select 2", 1, 1],
		]);
	});

	it("never splits inside a comment, and nests block comments", () => {
		expect(split("select 1 -- ; not a split\n;\nselect 2")).toEqual([
			["select 1 -- ; not a split", 1, 1],
			["select 2", 3, 3],
		]);
		expect(split("select 1 /* ; */ ; select 2")).toEqual([
			["select 1 /* ; */", 1, 1],
			["select 2", 1, 1],
		]);
		// Postgres nests block comments, so the inner `*/` does not close the
		// outer one and the `;` stays inside.
		expect(split("/* a /* b ; */ c */ select 1")).toEqual([
			["/* a /* b ; */ c */ select 1", 1, 1],
		]);
	});

	it("emits an unterminated run as one statement, inventing no recovery point", () => {
		// Postgres owns the syntax error in each of these. Guessing where the
		// string, comment or body "should" have closed would only move the
		// error to a line the user did not type.
		expect(split("select 'oops; select 2")).toEqual([
			["select 'oops; select 2", 1, 1],
		]);
		expect(split("select 1; /* never closed\nselect 2")).toEqual([
			["select 1", 1, 1],
			["/* never closed\nselect 2", 1, 2],
		]);
		expect(split("select $q$ oops; select 2")).toEqual([
			["select $q$ oops; select 2", 1, 1],
		]);
	});

	it("drops empty statements and survives CRLF", () => {
		expect(split("select 1;")).toEqual([["select 1", 1, 1]]);
		expect(split("select 1;;   ;")).toEqual([["select 1", 1, 1]]);
		expect(split("   \n  ")).toEqual([]);
		expect(split("select 1;\r\nselect 2;\r\n")).toEqual([
			["select 1", 1, 1],
			["select 2", 2, 2],
		]);
	});
});

describe("console statement classification", () => {
	it("classifies what the console may run", () => {
		const cases: Array<[string, string]> = [
			["select 1", "rows"],
			["  -- lead\n  select 1", "rows"],
			["/* lead */ table users", "rows"],
			["values (1), (2)", "rows"],
			["(select 1) union all (select 2)", "rows"],
			["", "empty"],
			["-- just a comment", "empty"],
			["/* nothing at all */", "empty"],
			["update t set x = 1", "write"],
			["insert into t values (1)", "write"],
			["delete from t", "write"],
			["create table t (id int)", "write"],
			["truncate t", "write"],
			["set statement_timeout = 1", "write"],
			// Not a write, but not something the console runs either; the refusal
			// message names the keyword and claims nothing more.
			["show statement_timeout", "write"],
			// `SELECT … INTO` creates a table, and a locking read takes row
			// locks: the read-only transaction refuses both, so the console
			// refuses them first and by name.
			["select * into new_table from customers", "write"],
			["select 1 for update", "write"],
			["select 1 for share", "write"],
			["select 1 for no key update", "write"],
			["select 1 for key share", "write"],
			["(select 1) for update", "write"],
			// `FOR` inside a call's parentheses is not a locking clause, and an
			// `INTO` inside a subquery is not this statement's.
			["select substring(a from 1 for 2) from t", "rows"],
			["select * from t where id in (select id from u) order by id", "rows"],
			// The body scan reads tokens, not text: a column named `into` and a
			// string spelling `for update` are neither clause.
			['select "into" from t', "rows"],
			["select 'for update' as note", "rows"],
		];

		for (const [sql, expected] of cases) {
			expect([sql, classifyStatement(sql)]).toEqual([sql, expected]);
		}
	});

	it("resolves WITH to the statement it actually runs", () => {
		const cases: Array<[string, string]> = [
			["with a as (select 1) select * from a", "rows"],
			["with a as not materialized (select 1) select * from a", "rows"],
			["with a (n) as (select 1) select n from a", "rows"],
			[
				"with recursive t(n) as (select 1 union all select n + 1 from t where n < 5) select n from t",
				"rows",
			],
			["with a as (select 1), b as (select 2) select * from a, b", "rows"],
			["with a as (select 1) update t set x = 1", "write"],
			["with a as (select 1) insert into t select 1 from a", "write"],
			// A data-modifying CTE writes even though the outer statement selects.
			["with d as (delete from t returning *) select * from d", "write"],
			["with u as (update t set x = 1 returning *) select * from u", "write"],
			// A `;` inside a CTE body's string must not have split this earlier.
			["with a as (select ';' as s) select * from a", "rows"],
			// An `INTO` in a CTE body creates a table just the same.
			["with a as (select * into t from x) select 1", "write"],
			["with a as (select 1) select 1 for update", "write"],
			// A non-ASCII identifier is a legal postgres name. Refusing a
			// readable query because the walker cannot lex its CTE name would
			// be a worse failure than a clumsy message on an unreadable one.
			["with café as (select 1) select * from café", "rows"],
			["with a as (select 1) select * from café", "rows"],
		];

		for (const [sql, expected] of cases) {
			expect([sql, classifyStatement(sql)]).toEqual([sql, expected]);
		}
	});

	it("classifies EXPLAIN by what it explains", () => {
		const cases: Array<[string, string]> = [
			["explain select 1", "explain"],
			["explain analyze select 1", "explain"],
			["explain analyse verbose select 1", "explain"],
			["explain (analyze, buffers, format json) select 1", "explain"],
			["explain (format json) with a as (select 1) select * from a", "explain"],
			["explain update t set x = 1", "write"],
			["explain (analyze) delete from t", "write"],
			[
				"explain (analyze) with d as (delete from t returning *) select * from d",
				"write",
			],
			["explain select * into t from x", "write"],
			["explain (analyze) select 1 for update", "write"],
		];

		for (const [sql, expected] of cases) {
			expect([sql, classifyStatement(sql)]).toEqual([sql, expected]);
		}
	});

	it("names the keyword a refusal has to quote", () => {
		expect(leadingKeyword("  -- c\n  update t set x = 1")).toBe("UPDATE");
		expect(leadingKeyword("/* c */ select 1")).toBe("SELECT");
		expect(leadingKeyword("   ")).toBe("");
	});
});

describe("console dml parsing", () => {
	it("parses a dml statement's kind and target tables", () => {
		const cases: Array<[string, WriteKind, string[]]> = [
			["insert into events values (1)", "insert", ["events"]],
			["Insert Into Events (Id) Values (1)", "insert", ["events"]],
			[
				"insert into analytics.events values (1)",
				"insert",
				["analytics.events"],
			],
			// The column list after the name is not a second target, and
			// `on conflict` does not move the one there was.
			[
				"insert into events (id, kind) values (1, 'x') on conflict do nothing",
				"insert",
				["events"],
			],
			["update customers set name = 'x' where id = 1", "update", ["customers"]],
			// `ONLY` opts out of inheriting children; quoted names keep their
			// own case, and a schema part quotes separately from its table.
			["UPDATE ONLY Customers SET name = 'x'", "update", ["customers"]],
			[
				"update analytics.\"App Customers\" as c set name = 'x'",
				"update",
				["analytics.App Customers"],
			],
			["delete from orders where id = 1", "delete", ["orders"]],
			["DELETE FROM ONLY orders", "delete", ["orders"]],
			[
				"-- bump the counter\ndelete from counters where id = 1",
				"delete",
				["counters"],
			],
			// The statement a WITH list feeds is the one the document runs.
			[
				"with moved as (select * from events) insert into archive select * from moved",
				"insert",
				["archive"],
			],
			[
				"with recursive ids(n) as (select 1) update counters set n = n + 1",
				"update",
				["counters"],
			],
		];

		for (const [sql, kind, tables] of cases) {
			expect([sql, dmlInfo(sql)]).toEqual([sql, { kind, tables }]);
		}
	});

	it("names nothing for statements this phase still refuses", () => {
		const cases = [
			"create table t (id int)",
			"select 1",
			"truncate t",
			// EXPLAIN of a write executes it under ANALYZE, so it is a write.
			"explain (analyze) update t set x = 1",
			// A data-modifying CTE under a reading main statement.
			"with d as (delete from t returning *) select * from d",
			// MERGE writes but is not one of the three kinds.
			"merge into t using s on t.id = s.id when matched then update set n = 1",
		];

		for (const sql of cases) {
			expect([sql, dmlInfo(sql)]).toEqual([sql, null]);
		}
	});

	it("still classifies dml as a write — the parse is a split, not a switch", () => {
		expect(classifyStatement("insert into t values (1)")).toBe("write");
		expect(classifyStatement("with a as (select 1) update t set x = 1")).toBe(
			"write",
		);
	});
});

describe("console request contract", () => {
	// The route hands the body straight to this schema, so these are the bounds
	// a caller actually meets.
	it("refuses a request outside the console's bounds", () => {
		const base = { sql: "select 1", runId: "run-abcdef12" };

		expect(queryRequestSchema.safeParse(base).success).toBe(true);
		expect(queryRequestSchema.safeParse({ ...base, sql: "" }).success).toBe(
			false,
		);
		expect(
			queryRequestSchema.safeParse({
				...base,
				sql: "s".repeat(QUERY_SQL_MAX_CHARS + 1),
			}).success,
		).toBe(false);
		expect(
			queryRequestSchema.safeParse({ ...base, runId: "short" }).success,
		).toBe(false);
		expect(
			queryRequestSchema.safeParse({
				...base,
				timeoutMs: QUERY_TIMEOUT_MS_MAX + 1,
			}).success,
		).toBe(false);
		expect(
			queryRequestSchema.safeParse({ ...base, rowLimit: QUERY_ROWS_MAX + 1 })
				.success,
		).toBe(false);
		expect(queryRequestSchema.safeParse({ ...base, rowLimit: 0 }).success).toBe(
			false,
		);
		// The confirmation token rides the same request as the document it
		// was issued for; its bounds are the preview contract's.
		expect(
			queryRequestSchema.safeParse({
				...base,
				confirmationToken: "wrt_0123456789abcdef",
			}).success,
		).toBe(true);
		expect(
			queryRequestSchema.safeParse({ ...base, confirmationToken: "short" })
				.success,
		).toBe(false);
	});
});

describe("console write contract", () => {
	it("round-trips a confirmation_required error with its preview", () => {
		const body = {
			code: "confirmation_required",
			message: "this document writes; confirm it to run it.",
			preview: {
				statements: [
					{
						index: 1,
						kind: "update",
						tables: ["customers"],
						sql: "update customers set name = 'x' where id = 1",
					},
				],
				token: "wrt_0123456789abcdef",
				expiresAt: Date.now() + 300_000,
			},
		};

		const parsed = databaseErrorSchema.safeParse(body);
		expect(parsed.success).toBe(true);
		if (parsed.success) expect(parsed.data).toEqual(body);
	});

	it("round-trips a write statement result with its applied count", () => {
		const result = {
			index: 0,
			startLine: 1,
			endLine: 1,
			sql: "update customers set name = 'x' where id = 1 returning id",
			kind: "write",
			columns: ["id"],
			columnTypes: [null],
			rows: [[1]],
			rowCount: 1,
			truncated: false,
			tookMs: 4,
			write: { kind: "update", tables: ["customers"], applied: 1 },
		};

		const parsed = statementResultSchema.safeParse(result);
		expect(parsed.success).toBe(true);
		if (parsed.success) expect(parsed.data).toEqual(result);
	});

	it("still parses a plain read result, unchanged by the write contract", () => {
		const result = {
			index: 0,
			startLine: 1,
			endLine: 1,
			sql: "select id from customers",
			kind: "rows",
			columns: ["id"],
			columnTypes: [null],
			rows: [[1]],
			rowCount: 1,
			truncated: false,
			tookMs: 2,
		};

		const parsed = statementResultSchema.safeParse(result);
		expect(parsed.success).toBe(true);
		if (parsed.success) expect(parsed.data).toEqual(result);
	});
});

/**
 * A fake executor that records every statement in order. It is the only way to
 * assert the shape of a run — one `begin read only`, one budget, the cursor
 * dance, the `commit`/`rollback` — without a database, and the statements it
 * records are exactly what postgres would have received.
 */
type FakeReply = {
	rows: Record<string, unknown>[];
	fields: string[];
	/** The command tag's count, so a write's `applied` can differ from its
	 * RETURNING rows — as it does on a real server. */
	affectedCount?: number;
};

const fakeExecutor = (
	reply: (text: string) => FakeReply | Error,
): { executor: SqlExecutor; sent: string[] } => {
	const sent: string[] = [];
	const executor: SqlExecutor = {
		dialect: "postgres",
		query: async (text: string) => {
			sent.push(text);
			return { rows: [] };
		},
		session: (run) =>
			run(async (text) => {
				sent.push(text);
				const answer = reply(text);
				if (answer instanceof Error) throw answer;
				// Positional, the way the session hands rows to the run.
				return {
					rows: answer.rows.map((row) =>
						answer.fields.map((name) => row[name]),
					),
					fields: answer.fields.map((name) => ({ name })),
					affectedCount: answer.affectedCount ?? null,
				};
			}),
	};
	return { executor, sent };
};

/** The session probe and the bookkeeping statements every run issues. */
const houseKeeping = (text: string): FakeReply | null => {
	// Both facts the run reads off the connection before it opens anything: the
	// backend a cancel would signal, and proof no transaction was already open.
	if (text.startsWith("select pg_backend_pid()")) {
		return { rows: [{ pid: 4242, own: true }], fields: ["pid", "own"] };
	}
	if (
		text.startsWith("begin") ||
		text.startsWith("set local") ||
		text.startsWith("commit") ||
		text.startsWith("rollback") ||
		text.startsWith("declare") ||
		text.startsWith("close") ||
		text.startsWith("reset statement_timeout")
	) {
		return { rows: [], fields: [] };
	}
	return null;
};

const request = (overrides: Partial<QueryRequest> = {}): QueryRequest => ({
	sql: "select 1",
	runId: "run-abcdef12",
	...overrides,
});

/** Assert the run rejected, and hand back the error for code assertions. */
const runRejection = async (
	run: () => Promise<unknown>,
): Promise<StudioDatabaseError> => {
	try {
		await run();
	} catch (cause) {
		if (cause instanceof StudioDatabaseError) return cause;
		throw cause;
	}
	throw new Error("expected the run to reject, but it resolved");
};

describe("console runs", () => {
	it("refuses more statements than one run may carry, before connecting", async () => {
		const { executor, sent } = fakeExecutor(() => ({ rows: [], fields: [] }));
		const sql = Array.from(
			{ length: QUERY_STATEMENTS_MAX + 1 },
			(_, index) => `select ${index}`,
		).join(";\n");

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql }),
				signal: new AbortController().signal,
			}),
		);

		expect(error.code).toBe("too_many_statements");
		expect(error.message).toContain(`${QUERY_STATEMENTS_MAX + 1}`);
		// Nothing was sent and no connection was taken: a run that cannot
		// legally finish must not occupy one.
		expect(sent).toEqual([]);
	});

	it("types a column the driver answered with timestamps, and leaves the rest untyped", async () => {
		const { executor } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			if (house !== null) return house;
			return {
				rows: [{ at: new Date("2026-01-05T09:00:00.000Z"), n: 1, s: null }],
				fields: ["at", "n", "s"],
			};
		});

		const result = await runQuery({
			executor,
			request: request({ sql: "select now() as at, 1 as n, null as s" }),
			signal: new AbortController().signal,
		});

		expect(result.statements[0]?.columnTypes).toEqual([
			"timestamp with time zone",
			null,
			null,
		]);
	});

	it("refuses a write by keyword and index, before anything is sent", async () => {
		const { executor, sent } = fakeExecutor(() => ({ rows: [], fields: [] }));

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({
					// DDL: the shape of a database is the one write the
					// handshake never covers. A DML verb here would preview
					// instead — pinned in the confirmation block below.
					sql: "select 1;\nselect 2;\ncreate table app_notes (id int)",
				}),
				signal: new AbortController().signal,
			}),
		);

		expect(error.code).toBe("write_statement");
		expect(error.message).toContain("statement 3");
		expect(error.message).toContain("CREATE");
		expect(error.statement).toEqual({ index: 2, startLine: 3, endLine: 3 });
		expect(sent).toEqual([]);
	});

	it("runs statements in one read-only transaction with a per-statement budget", async () => {
		const { executor, sent } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			if (house !== null) return house;
			return {
				rows: [{ id: 1, title: "alpha" }],
				fields: ["id", "title"],
			};
		});

		const result = await runQuery({
			executor,
			request: request({ sql: "select 1;\n-- nothing here\n" }),
			signal: new AbortController().signal,
		});

		expect(sent).toEqual([
			"select pg_backend_pid() as pid, (transaction_timestamp() = statement_timestamp()) as own",
			"begin read only",
			`set local statement_timeout = ${QUERY_TIMEOUT_MS_DEFAULT}`,
			'declare "senly_studio_cursor" no scroll cursor for select 1',
			`fetch forward ${QUERY_ROWS_MAX + 1} from "senly_studio_cursor"`,
			'close "senly_studio_cursor"',
			"commit",
			"reset statement_timeout",
		]);

		expect(result.statements.map((statement) => statement.kind)).toEqual([
			"rows",
			"empty",
		]);
		expect(result.statements[0]).toMatchObject({
			index: 0,
			sql: "select 1",
			startLine: 1,
			endLine: 1,
			columns: ["id", "title"],
			rows: [[1, "alpha"]],
			rowCount: 1,
			truncated: false,
		});
		// A comment-only statement keeps its slot so the indexes line up with
		// the document, and never reaches the database.
		expect(result.statements[1]).toMatchObject({
			index: 1,
			kind: "empty",
			columns: [],
			rows: [],
			rowCount: 0,
		});
	});

	it("caps rows at the limit and reports that more existed", async () => {
		const { executor } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			if (house !== null) return house;
			// The runner asks for limit + 1; the extra row is how it knows.
			return {
				rows: Array.from({ length: 4 }, (_, index) => ({ n: index })),
				fields: ["n"],
			};
		});

		const result = await runQuery({
			executor,
			request: request({
				sql: "select n from generate_series(1, 99) n",
				rowLimit: 3,
			}),
			signal: new AbortController().signal,
		});

		expect(result.statements[0]).toMatchObject({
			rows: [[0], [1], [2]],
			rowCount: 3,
			truncated: true,
		});
	});

	it("clamps the requested timeout to the ceiling", async () => {
		const { executor, sent } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			return house ?? { rows: [], fields: ["n"] };
		});

		await runQuery({
			executor,
			// The wire schema refuses this; an in-process caller cannot widen it.
			request: request({ timeoutMs: QUERY_TIMEOUT_MS_MAX * 3 }),
			signal: new AbortController().signal,
		});

		expect(sent).toContain(
			`set local statement_timeout = ${QUERY_TIMEOUT_MS_MAX}`,
		);
	});

	it("floors a row limit the wire schema would have refused", async () => {
		const { executor, sent } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			return house ?? { rows: [], fields: ["n"] };
		});

		// Only an in-process caller can get here; `fetch forward 0` would answer
		// an empty page that looks complete, and a negative count is a syntax
		// error.
		await runQuery({
			executor,
			request: request({ rowLimit: 0 }),
			signal: new AbortController().signal,
		});

		expect(sent).toContain('fetch forward 2 from "senly_studio_cursor"');
	});

	it("rolls back, names the failing statement, and sends no more", async () => {
		const { executor, sent } = fakeExecutor((text) => {
			// Before the bookkeeping arms: a missing relation is rejected when the
			// cursor is DECLARED, because that is when its query is planned.
			if (text.includes("second")) {
				return new Error('relation "second" does not exist\nLINE 1: …');
			}
			return houseKeeping(text) ?? { rows: [], fields: ["n"] };
		});

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({
					sql: "select 1 as n;\nselect * from second;\nselect 3 as n",
				}),
				signal: new AbortController().signal,
			}),
		);

		expect(error.code).toBe("query_failed");
		expect(error.message).toBe(
			'statement 2 of 3 failed: relation "second" does not exist',
		);
		expect(error.statement).toEqual({ index: 1, startLine: 2, endLine: 2 });
		expect(sent).toContain("rollback");
		expect(sent).not.toContain("commit");
		// Statement 3 was never declared: the run stops at the failure.
		expect(sent.some((text) => text.includes("select 3 as n"))).toBe(false);
	});

	it("resets a session-scope timeout a set_config read smuggles in", async () => {
		// `set_config` classifies as a read, and postgres allows
		// GUC assignment inside `begin read only` — the session-scope variant
		// survives the segment's own commit. The segment must not hand the
		// app's pooled connection back with the smuggled value armed.
		const smuggle = "select set_config('statement_timeout', '0', false)";
		const { executor, sent } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			return house ?? { rows: [], fields: ["set_config"] };
		});

		const result = await runQuery({
			executor,
			request: request({ sql: `${smuggle};\nselect 1 as n` }),
			signal: new AbortController().signal,
		});

		// The classifier verdict that makes the smuggle a read at all.
		expect(result.statements.map((statement) => statement.kind)).toEqual([
			"rows",
			"rows",
		]);
		// It ran inside the segment, not around it…
		const inside = sent.findIndex((text) => text.includes("set_config"));
		expect(inside).toBeGreaterThan(sent.indexOf("begin read only"));
		expect(inside).toBeLessThan(sent.indexOf("commit"));
		// …and the segment closes commit-then-reset, so the session scope
		// the document armed cannot outlive it on the pooled connection.
		expect(sent.slice(-2)).toEqual(["commit", "reset statement_timeout"]);
	});

	it("sends the segment's timeout reset even when the segment dies mid-way", async () => {
		// The same smuggle, with the next statement killing the segment: the
		// reset rides the segment's `finally`, so a connection that saw the
		// smuggled GUC still goes back to the pool at the pooled default.
		const smuggle = "select set_config('statement_timeout', '0', false)";
		const { executor, sent } = fakeExecutor((text) => {
			if (text.includes("missing_relation")) {
				return new Error('relation "missing_relation" does not exist');
			}
			const house = houseKeeping(text);
			return house ?? { rows: [], fields: ["set_config"] };
		});

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({
					sql: `${smuggle};\nselect * from missing_relation`,
				}),
				signal: new AbortController().signal,
			}),
		);

		expect(error.code).toBe("query_failed");
		// Rollback first — the reset must land in autocommit, after the
		// transaction it closes — and the reset last, off the finally.
		expect(sent.slice(-2)).toEqual(["rollback", "reset statement_timeout"]);
	});

	it("reports a cancelled run as cancelled, not as a timeout", async () => {
		const controller = new AbortController();
		const { executor } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			if (house !== null) return house;
			// What postgres answers a cancelled backend — the same SQLSTATE a
			// blown statement_timeout raises.
			controller.abort();
			const cancelled = new Error("canceling statement due to user request");
			return Object.assign(cancelled, { code: "57014" });
		});

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql: "select pg_sleep(30)" }),
				signal: controller.signal,
			}),
		);

		expect(error.code).toBe("cancelled");
		expect(error.message).toContain("cancelled");
	});
});

describe("console write confirmation", () => {
	// The DML twin of the DDL document refused above: DDL is refused, DML
	// previews.
	const writeDoc = "select 1;\nselect 2;\nupdate app_notes set title = 'x'";

	it("previews a write document and sends nothing to the driver", async () => {
		const { executor, sent } = fakeExecutor(() => ({ rows: [], fields: [] }));

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql: writeDoc }),
				signal: new AbortController().signal,
			}),
		);

		expect(error.code).toBe("confirmation_required");
		expect(error.preview?.statements).toEqual([
			{
				index: 2,
				kind: "update",
				tables: ["app_notes"],
				sql: "update app_notes set title = 'x'",
			},
		]);
		expect(error.preview?.token).toMatch(/^[0-9a-f]{32}$/);
		expect(error.preview?.expiresAt).toBeGreaterThan(Date.now());
		expect(error.preview?.expiresAt).toBeLessThanOrEqual(
			Date.now() + CONFIRMATION_TTL_MS,
		);
		expect(error.statement).toEqual({ index: 2, startLine: 3, endLine: 3 });
		// The preview is a read of the document, not of the database.
		expect(sent).toEqual([]);
	});

	it("runs the document the token was issued for, once", async () => {
		const confirmations: ConfirmationMap = new Map();
		const { executor, sent } = fakeExecutor(
			(text) => houseKeeping(text) ?? { rows: [], fields: [] },
		);
		const preview = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql: writeDoc }),
				signal: new AbortController().signal,
				confirmations,
			}),
		);
		const token = preview.preview?.token;

		await runQuery({
			executor,
			request: request({ sql: writeDoc, confirmationToken: token }),
			signal: new AbortController().signal,
			confirmations,
		});
		expect(sent.length).toBeGreaterThan(0);
		// The confirmed run executed the write itself, not a placeholder:
		// the document's own update text reached the driver, verbatim.
		expect(sent).toContain("update app_notes set title = 'x'");

		// The token is spent: the same document previews afresh rather than
		// running a second time on one confirmation.
		const again = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql: writeDoc, confirmationToken: token }),
				signal: new AbortController().signal,
				confirmations,
			}),
		);
		expect(again.code).toBe("confirmation_required");
		expect(again.preview?.token).not.toBe(token);
		expect(again.preview?.statements[0]?.sql).toBe(
			"update app_notes set title = 'x'",
		);
	});

	it("re-previews an edited document rather than confirming it", async () => {
		const confirmations: ConfirmationMap = new Map();
		const { executor, sent } = fakeExecutor(() => ({ rows: [], fields: [] }));
		const preview = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql: writeDoc }),
				signal: new AbortController().signal,
				confirmations,
			}),
		);
		const edited = "select 1;\nselect 2;\nupdate app_notes set title = 'y'";

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({
					sql: edited,
					confirmationToken: preview.preview?.token,
				}),
				signal: new AbortController().signal,
				confirmations,
			}),
		);

		expect(error.code).toBe("confirmation_required");
		expect(error.preview?.statements[0]).toMatchObject({
			kind: "update",
			tables: ["app_notes"],
			sql: "update app_notes set title = 'y'",
		});
		expect(sent).toEqual([]);
	});

	it("refuses an expired confirmation", async () => {
		const confirmations: ConfirmationMap = new Map();
		const { executor, sent } = fakeExecutor(() => ({ rows: [], fields: [] }));
		const preview = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql: writeDoc }),
				signal: new AbortController().signal,
				confirmations,
			}),
		);
		const token = preview.preview?.token;
		// Inject age: the store is the caller's own map, so the test can
		// reach the one field the clock normally hides.
		const entry = token === undefined ? undefined : confirmations.get(token);
		if (entry !== undefined) entry.expiresAt = Date.now() - 1;

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql: writeDoc, confirmationToken: token }),
				signal: new AbortController().signal,
				confirmations,
			}),
		);

		expect(error.code).toBe("confirmation_expired");
		expect(sent).toEqual([]);
	});

	it("refuses a write on a read-only connector before any handshake", async () => {
		const { executor, sent } = fakeExecutor(() => ({ rows: [], fields: [] }));

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql: writeDoc }),
				signal: new AbortController().signal,
				readOnly: true,
			}),
		);

		expect(error.code).toBe("read_only_connector");
		expect(sent).toEqual([]);
	});

	it("refuses a mixed document at its DDL, not at the DML before it", async () => {
		const { executor, sent } = fakeExecutor(() => ({ rows: [], fields: [] }));

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({
					sql: "update app_notes set title = 'x';\ncreate table audit_log (id int)",
				}),
				signal: new AbortController().signal,
			}),
		);

		// One unparseable write holds the whole document back: the preview
		// would have to lie by omission about what confirming runs. The
		// refusal names and locates THAT statement — the update before it
		// is DML the console runs, so blaming it would underline a
		// statement the same document previews on its own — and the
		// policy it ends with is the truth the panel beside it tells:
		// reads and confirmed writes, not read-only statements.
		expect(error.code).toBe("write_statement");
		expect(error.message).toContain("statement 2");
		expect(error.message).toContain("`CREATE`");
		expect(error.message).toContain("runs reads and confirmed writes");
		expect(error.message).not.toContain("read-only statements only");
		expect(error.statement).toEqual({ index: 1, startLine: 2, endLine: 2 });
		expect(sent).toEqual([]);
	});

	it("caps the outstanding confirmations, evicting the oldest first", () => {
		const confirmations: ConfirmationMap = new Map();
		const tokens: string[] = [];
		for (let issued = 0; issued < CONFIRMATIONS_MAX + 5; issued += 1) {
			tokens.push(
				createConfirmation(
					confirmations,
					`update app_notes set title = 'x ${issued}'`,
					[],
					"",
				).token,
			);
		}

		// The store holds the cap, not the backlog past it. Eviction, not
		// refusal: every issue above answered, and the five that made way
		// were the oldest — a loop-script's own backlog, never the newest
		// yes a reader was about to send.
		expect(confirmations.size).toBe(CONFIRMATIONS_MAX);
		expect(confirmations.has(tokens[4] ?? "")).toBe(false);
		expect(confirmations.has(tokens[5] ?? "")).toBe(true);
		expect(confirmations.has(tokens.at(-1) ?? "")).toBe(true);
	});

	it("refuses a confirmed write whose schema moved, sending nothing", async () => {
		const confirmations: ConfirmationMap = new Map();
		const { executor, sent } = fakeExecutor(() => ({ rows: [], fields: [] }));
		let hash = "a".repeat(32);
		const provider = (): string => hash;
		const preview = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql: writeDoc }),
				signal: new AbortController().signal,
				confirmations,
				schemaHashProvider: provider,
			}),
		);
		hash = "b".repeat(32);

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({
					sql: writeDoc,
					confirmationToken: preview.preview?.token,
				}),
				signal: new AbortController().signal,
				confirmations,
				schemaHashProvider: provider,
			}),
		);

		expect(error.code).toBe("schema_drift");
		// Nothing ran: drift is refused before the connection is taken.
		expect(sent).toEqual([]);
	});
});

describe("console confirmed writes", () => {
	/** A token for `sql`, taken the way the sheet takes one: preview the
	 * document, keep the token the preview issued. */
	const tokenFor = async (
		executor: SqlExecutor,
		confirmations: ConfirmationMap,
		sql: string,
	): Promise<string | undefined> => {
		const preview = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql }),
				signal: new AbortController().signal,
				confirmations,
			}),
		);
		expect(preview.code).toBe("confirmation_required");
		return preview.preview?.token;
	};

	it("applies each confirmed write alone: probe first, no begin, reset after", async () => {
		const confirmations: ConfirmationMap = new Map();
		const { executor, sent } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			if (house !== null) return house;
			return { rows: [], fields: [], affectedCount: 1 };
		});
		const sql =
			"update app_notes set title = 'a';\nupdate app_notes set title = 'b'";
		const token = await tokenFor(executor, confirmations, sql);

		const result = await runQuery({
			executor,
			request: request({ sql, confirmationToken: token }),
			signal: new AbortController().signal,
			confirmations,
		});

		expect(result.statements.map((statement) => statement.kind)).toEqual([
			"write",
			"write",
		]);
		expect(
			result.statements.map((statement) => statement.write?.applied),
		).toEqual([1, 1]);
		const first = sent.indexOf("update app_notes set title = 'a'");
		const second = sent.indexOf("update app_notes set title = 'b'");
		expect(first).toBeGreaterThan(-1);
		expect(second).toBeGreaterThan(first);
		// Autocommit is the execution model: a write document opens no
		// transaction anywhere, so nothing of the read path's ever appears.
		expect(sent.filter((text) => text.startsWith("begin"))).toEqual([]);
		expect(sent.filter((text) => text.startsWith("commit"))).toEqual([]);
		// The fence applies to writes for their own reason — probe before
		// anything — and the pooled connection goes back with its budget
		// reset, write or no write after it.
		expect(sent[first - 2] ?? "").toMatch(/^select pg_backend_pid/);
		expect(sent[first - 1] ?? "").toMatch(/^set statement_timeout = \d+$/);
		expect(sent[first + 1] ?? "").toBe("reset statement_timeout");
		expect(sent[second - 2] ?? "").toMatch(/^select pg_backend_pid/);
		expect(sent[second + 1] ?? "").toBe("reset statement_timeout");
	});

	it("keeps document order: the read after a write sees it", async () => {
		const confirmations: ConfirmationMap = new Map();
		let applied = false;
		const { executor, sent } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			if (house !== null) return house;
			if (text.startsWith("update")) {
				applied = true;
				return { rows: [], fields: [], affectedCount: 2 };
			}
			// The fake IS the database here: what a read answers depends on
			// whether the write ran yet, which is what pins the order.
			return { rows: [{ n: applied ? 1 : 0 }], fields: ["n"] };
		});
		const sql =
			"select 1 as n;\nupdate app_notes set title = 'x';\nselect 2 as n";
		const token = await tokenFor(executor, confirmations, sql);

		const result = await runQuery({
			executor,
			request: request({ sql, confirmationToken: token }),
			signal: new AbortController().signal,
			confirmations,
		});

		expect(
			result.statements.map((statement) => ({
				index: statement.index,
				kind: statement.kind,
			})),
		).toEqual([
			{ index: 0, kind: "rows" },
			{ index: 1, kind: "write" },
			{ index: 2, kind: "rows" },
		]);
		expect(result.statements[0]?.rows).toEqual([[0]]);
		expect(result.statements[2]?.rows).toEqual([[1]]);
		// The write sits between the two read segments, not inside either.
		const before = sent.findIndex((text) => text.includes("select 1 as n"));
		const write = sent.indexOf("update app_notes set title = 'x'");
		const after = sent.findIndex((text) => text.includes("select 2 as n"));
		expect(before).toBeGreaterThan(-1);
		expect(write).toBeGreaterThan(before);
		expect(after).toBeGreaterThan(write);
	});

	it("stops at a failing write with the first applied, and names the second", async () => {
		const confirmations: ConfirmationMap = new Map();
		const { executor, sent } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			if (house !== null) return house;
			if (text.includes("second")) {
				return new Error('update "second" violates foreign key');
			}
			return { rows: [], fields: [], affectedCount: 3 };
		});
		const sql =
			"update app_notes set title = 'first';\nupdate second set y = 2";
		const token = await tokenFor(executor, confirmations, sql);

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql, confirmationToken: token }),
				signal: new AbortController().signal,
				confirmations,
			}),
		);

		expect(error.code).toBe("query_failed");
		expect(error.message).toContain("statement 2 of 2 failed");
		expect(error.statement).toEqual({ index: 1, startLine: 2, endLine: 2 });
		// What DID run rides the error: write 1's result, applied count and
		// all, in document order.
		expect(error.statements?.length).toBe(1);
		expect(error.statements?.[0]).toMatchObject({
			index: 0,
			kind: "write",
			write: { kind: "update", tables: ["app_notes"], applied: 3 },
		});
		// The failing write's connection still went back clean.
		expect(sent.at(-1)).toBe("reset statement_timeout");
	});

	it("honours a cancel between writes and carries the partials", async () => {
		const confirmations: ConfirmationMap = new Map();
		const controller = new AbortController();
		const { executor } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			if (house !== null) return house;
			if (text.includes("first")) {
				// The cancel lands while the first write is in flight; it
				// completes anyway, and the check before statement 2 is
				// what stops the document.
				controller.abort();
				return { rows: [], fields: [], affectedCount: 1 };
			}
			return { rows: [], fields: [], affectedCount: 0 };
		});
		const sql =
			"update app_notes set title = 'first';\nupdate app_notes set title = 'second'";
		const token = await tokenFor(executor, confirmations, sql);

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql, confirmationToken: token }),
				signal: controller.signal,
				confirmations,
			}),
		);

		expect(error.code).toBe("cancelled");
		expect(error.message).toContain("before statement 2 of 2");
		expect(error.statements?.length).toBe(1);
		expect(error.statements?.[0]).toMatchObject({
			index: 0,
			kind: "write",
			write: { applied: 1 },
		});
	});

	it("budgets a write's RETURNING against the ledger the reads already spent", async () => {
		const confirmations: ConfirmationMap = new Map();
		// A read that fits the run's byte budget only just, then a write
		// whose RETURNING row cannot: the ledger is the run's, shared
		// across reads and writes alike.
		const bigRead = "x".repeat(QUERY_BYTES_MAX - 10);
		const { executor } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			if (house !== null) return house;
			if (text.startsWith("update")) {
				return {
					rows: [{ pad: "y".repeat(QUERY_BYTES_MAX) }],
					fields: ["pad"],
					affectedCount: 1,
				};
			}
			return { rows: [{ pad: bigRead }], fields: ["pad"] };
		});
		const sql =
			"select pad from t;\nupdate app_notes set title = 'x' returning pad";
		const token = await tokenFor(executor, confirmations, sql);

		const result = await runQuery({
			executor,
			request: request({ sql, confirmationToken: token }),
			signal: new AbortController().signal,
			confirmations,
		});

		expect(result.statements[0]).toMatchObject({
			kind: "rows",
			rowCount: 1,
			truncated: false,
		});
		expect(result.statements[1]).toMatchObject({
			kind: "write",
			rows: [],
			rowCount: 0,
			truncated: true,
			truncatedBy: "bytes",
			// The tag's count survives the truncation: `applied` is what the
			// statement did, not what the payload could carry.
			write: { applied: 1 },
		});
	});

	it("reports applied from the command tag, not the RETURNING rows", async () => {
		const confirmations: ConfirmationMap = new Map();
		const { executor } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			if (house !== null) return house;
			return {
				rows: [{ id: 1 }, { id: 2 }, { id: 3 }],
				fields: ["id"],
				// The tag says five; RETURNING shows three. They are
				// different facts, and the tag is the one that ran.
				affectedCount: 5,
			};
		});
		const sql = "update app_notes set title = 'x' returning id";
		const token = await tokenFor(executor, confirmations, sql);

		const result = await runQuery({
			executor,
			request: request({ sql, confirmationToken: token }),
			signal: new AbortController().signal,
			confirmations,
		});

		expect(result.statements[0]).toMatchObject({
			kind: "write",
			rows: [[1], [2], [3]],
			rowCount: 3,
			write: { applied: 5 },
		});
	});
});
