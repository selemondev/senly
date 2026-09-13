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
	QUERY_ROWS_MAX,
	QUERY_SQL_MAX_CHARS,
	QUERY_TIMEOUT_MS_MAX,
	queryRequestSchema,
} from "../src/lanes/database/contract";
import {
	classifyStatement,
	leadingKeyword,
	splitStatements,
} from "../src/lanes/database/run";

/** `[sql, startLine, endLine]` per statement, which is all these cases read. */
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
			// Not a write, but not something this phase runs either; the refusal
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
	});
});
