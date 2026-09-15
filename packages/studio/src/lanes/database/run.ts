/**
 * The SQL console's statement layer: what one document splits into, what each
 * statement is, and how a run of them reaches the database.
 *
 * The splitter is a postgres-only reduction of data-peek's dialect-aware
 * splitter (apps/desktop/src/main/lib/sql-parser.ts, MIT, Copyright (c) 2024
 * Rohith Gilla) with its line-range walk (lib/parse-statements.ts) folded in:
 * the same literal, comment and dollar-quote skipping, without the MySQL
 * backtick, `[bracket]`, `#`-comment and routine-`BEGIN…END` branches this lane
 * cannot meet, and with line numbers tracked during the single pass instead of
 * by re-finding each statement in the source.
 *
 * `classifyStatement` is a MESSAGE-QUALITY device, not a security boundary.
 * For reads the boundary is postgres': they run inside `begin read only`, so
 * a write the classifier misses among them is refused by the server with
 * SQLSTATE 25006 and rolled back. A confirmed write runs outside that
 * transaction by design — but only one the classifier named AND parsed as
 * DML ever reaches a confirmation. What the classifier buys is a refusal
 * that names the statement, its keyword and its lines before anything is
 * sent.
 */
import { createHash, randomUUID } from "node:crypto";

import * as z from "zod";

import { cellCost, elapsedSince, encodeCell } from "./cells";
import {
	QUERY_BYTES_MAX,
	QUERY_ROWS_MAX,
	QUERY_RUN_TIMEOUT_MS,
	QUERY_STATEMENTS_MAX,
	QUERY_TIMEOUT_MS_DEFAULT,
	QUERY_TIMEOUT_MS_MAX,
} from "./contract";
import type {
	CellValue,
	ExplainNode,
	QueryRequest,
	QueryResult,
	StatementKind,
	StatementLocation,
	StatementResult,
	WriteKind,
	WritePreview,
	WritePreviewStatement,
} from "./contract";
import { StudioDatabaseError, toDatabaseError } from "./errors";
import {
	inheritedTransaction,
	isOwnSession,
	OWN_TRANSACTION_COLUMN,
} from "./executor";
import type { SqlExecutor, SqlStatement, SqlStatementResult } from "./executor";
import { ExplainNotAPlanError, parseExplainJson } from "./explain";

/** One statement of a console document, with its 1-based line range. */
export type SplitStatement = {
	sql: string;
	startLine: number;
	endLine: number;
};

/** The wire's statement kinds plus the class the console refuses. */
export type StatementClass = StatementKind | "write";

const isSpace = (char: string): boolean =>
	char === " " ||
	char === "\n" ||
	char === "\r" ||
	char === "\t" ||
	char === "\f" ||
	char === "\v";

/**
 * A word may start with a letter or `_`; `$` never starts one here. Postgres
 * counts every non-ASCII character as a letter in an unquoted identifier, so
 * `café` is one word and not `CAF` followed by a token the CTE walker cannot
 * place — refusing a readable query over its own name would be worse than any
 * message this classifier writes.
 */
const isWordStart = (char: string): boolean =>
	(char >= "a" && char <= "z") ||
	(char >= "A" && char <= "Z") ||
	char === "_" ||
	char >= "\u0080";

const isDigit = (char: string): boolean => char >= "0" && char <= "9";

const isWordChar = (char: string): boolean =>
	isWordStart(char) || isDigit(char);

/**
 * `E'…'` is an escape string: a backslash escapes the next character. An
 * ordinary `'…'` does not, because postgres runs with
 * `standard_conforming_strings = on`.
 */
const isEscapeString = (sql: string, at: number): boolean => {
	const prefix = sql[at - 1] ?? "";
	if (prefix !== "E" && prefix !== "e") return false;
	const before = sql[at - 2];
	return before === undefined || !isWordChar(before);
};

const skipQuoted = (
	sql: string,
	at: number,
	quote: string,
	backslash: boolean,
): number => {
	let i = at + 1;
	while (i < sql.length) {
		const char = sql[i] ?? "";
		if (backslash && char === "\\") {
			i += 2;
			continue;
		}
		if (char === quote) {
			// A doubled quote is one literal character, not the end.
			if (sql[i + 1] === quote) {
				i += 2;
				continue;
			}
			return i + 1;
		}
		i++;
	}
	return sql.length;
};

const skipLineComment = (sql: string, at: number): number => {
	// Stops AT the newline, so the caller's line counter still sees it.
	const end = sql.indexOf("\n", at + 2);
	return end === -1 ? sql.length : end;
};

/** Postgres nests block comments, so an inner close marker ends only the inner one. */
const skipBlockComment = (sql: string, at: number): number => {
	let depth = 0;
	let i = at;
	while (i < sql.length) {
		if (sql[i] === "/" && sql[i + 1] === "*") {
			depth++;
			i += 2;
			continue;
		}
		if (sql[i] === "*" && sql[i + 1] === "/") {
			depth--;
			i += 2;
			if (depth === 0) return i;
			continue;
		}
		i++;
	}
	return sql.length;
};

/**
 * The index just past a dollar-quoted block. A tag follows identifier rules, so
 * `$1` is a bind parameter and not an opening tag — the deviation from
 * data-peek's scanner that keeps a parameterized statement from swallowing the
 * rest of the document.
 */
const skipDollarQuoted = (sql: string, at: number): number => {
	if (isDigit(sql[at + 1] ?? "")) return -1;
	let i = at + 1;
	while (i < sql.length && isWordChar(sql[i] ?? "")) i++;
	if (sql[i] !== "$") return -1;
	const tag = sql.slice(at, i + 1);
	const close = sql.indexOf(tag, i + 1);
	return close === -1 ? sql.length : close + tag.length;
};

/**
 * The index just past the literal, comment or dollar-quoted block starting at
 * `at`, or -1 when `at` is ordinary text. An unterminated run consumes the rest
 * of the document: postgres reports the syntax error, and inventing a recovery
 * point would only move it somewhere the user did not type.
 */
const skipOpaque = (sql: string, at: number): number => {
	const char = sql[at] ?? "";
	if (char === "'") return skipQuoted(sql, at, "'", isEscapeString(sql, at));
	if (char === '"') return skipQuoted(sql, at, '"', false);
	if (char === "-" && sql[at + 1] === "-") return skipLineComment(sql, at);
	if (char === "/" && sql[at + 1] === "*") return skipBlockComment(sql, at);
	if (char === "$") return skipDollarQuoted(sql, at);
	return -1;
};

/**
 * Split a console document into statements with 1-based line ranges. A trailing
 * semicolon and an empty statement between two of them produce nothing; a
 * leading comment belongs to the statement it introduces, because that is the
 * unit the editor underlines.
 */
export const splitStatements = (sql: string): SplitStatement[] => {
	const statements: SplitStatement[] = [];
	let line = 1;
	let start = -1;
	let end = -1;
	let startLine = 1;
	let endLine = 1;
	let i = 0;

	const flush = (): void => {
		if (start !== -1 && end > start) {
			statements.push({ sql: sql.slice(start, end), startLine, endLine });
		}
		start = -1;
		end = -1;
	};

	while (i < sql.length) {
		const char = sql[i] ?? "";
		if (char === "\n") {
			line++;
			i++;
			continue;
		}
		if (isSpace(char)) {
			i++;
			continue;
		}
		if (char === ";") {
			flush();
			i++;
			continue;
		}

		const opaque = skipOpaque(sql, i);
		const next = opaque === -1 ? i + 1 : opaque;
		if (start === -1) {
			start = i;
			startLine = line;
		}
		for (let j = i; j < next; j++) {
			if (sql[j] === "\n") line++;
		}
		end = next;
		endLine = line;
		i = next;
	}

	flush();
	return statements;
};

/** A bare word (upper-cased) or a single punctuation character. */
type Token = { text: string; start: number; end: number };

/**
 * The next token at or after `at`, with whitespace and comments skipped. A
 * string, quoted identifier or dollar-quoted block reports its opening
 * character and an `end` past the whole run, so no scan walks into one.
 */
const nextToken = (sql: string, at: number): Token | null => {
	let i = at;
	while (i < sql.length) {
		const char = sql[i] ?? "";
		if (isSpace(char)) {
			i++;
			continue;
		}
		if (
			(char === "-" && sql[i + 1] === "-") ||
			(char === "/" && sql[i + 1] === "*")
		) {
			i = skipOpaque(sql, i);
			continue;
		}
		break;
	}
	if (i >= sql.length) return null;

	const char = sql[i] ?? "";
	if (isWordStart(char)) {
		let end = i + 1;
		while (end < sql.length && isWordChar(sql[end] ?? "")) end++;
		return { text: sql.slice(i, end).toUpperCase(), start: i, end };
	}
	const opaque = skipOpaque(sql, i);
	return { text: char, start: i, end: opaque === -1 ? i + 1 : opaque };
};

/** The index just past the `)` matching the `(` at `at`. */
const skipParens = (sql: string, at: number): number => {
	let depth = 0;
	let i = at;
	while (i < sql.length) {
		const opaque = skipOpaque(sql, i);
		if (opaque !== -1) {
			i = opaque;
			continue;
		}
		const char = sql[i];
		if (char === "(") depth++;
		else if (char === ")") {
			depth--;
			i++;
			if (depth === 0) return i;
			continue;
		}
		i++;
	}
	return sql.length;
};

/** Leading keywords the console runs. Everything else is refused. */
const READ_KEYWORDS = new Set(["SELECT", "TABLE", "VALUES"]);

/** Words that may sit between `EXPLAIN` and the statement it explains. */
const EXPLAIN_WORDS = new Set(["ANALYZE", "ANALYSE", "VERBOSE"]);

/** Keywords that can open the statement a `WITH` list is attached to. */
const MAIN_KEYWORDS = new Set([
	"SELECT",
	"TABLE",
	"VALUES",
	"INSERT",
	"UPDATE",
	"DELETE",
	"MERGE",
	"WITH",
]);

/** The four locking strengths `SELECT … FOR` can name. */
const LOCKING_WORDS = new Set(["UPDATE", "SHARE", "NO", "KEY"]);

/** Past this much nesting the classifier refuses rather than recurses. */
const CLASSIFY_MAX_DEPTH = 8;

/**
 * Whether a read's own body turns it into something the read-only transaction
 * refuses. Two clauses do, and both sit after the leading keyword where a
 * check on that keyword alone never sees them:
 *
 * - `SELECT … INTO t` creates a table.
 * - `SELECT … FOR UPDATE` — and `FOR SHARE`, `FOR NO KEY UPDATE`,
 *   `FOR KEY SHARE` — takes row locks.
 *
 * Only this body counts: the scan skips parenthesised groups, so a subquery's
 * clauses and `substring(a from 1 for 2)` belong to nobody here, and it stops
 * at the `)` that closes the body when the caller started inside one (a CTE
 * body, or a parenthesised branch of a set operation).
 */
const bodyWrites = (sql: string, at: number): boolean => {
	let cursor = at;
	for (;;) {
		const token = nextToken(sql, cursor);
		if (token === null || token.text === ")") return false;
		if (token.text === "(") {
			cursor = skipParens(sql, token.start);
			continue;
		}
		if (token.text === "INTO") return true;
		if (token.text === "FOR") {
			const strength = nextToken(sql, token.end);
			if (strength !== null && LOCKING_WORDS.has(strength.text)) return true;
		}
		cursor = token.end;
	}
};

const classifyFrom = (
	sql: string,
	at: number,
	depth: number,
): StatementClass => {
	const head = nextToken(sql, at);
	if (head === null) return "empty";
	if (depth > CLASSIFY_MAX_DEPTH) return "write";
	if (READ_KEYWORDS.has(head.text)) {
		return bodyWrites(sql, head.end) ? "write" : "rows";
	}
	if (head.text === "EXPLAIN") return classifyExplain(sql, head.end, depth);
	if (head.text === "WITH") return classifyWith(sql, head.end, depth);
	// A parenthesized query: `(select 1) union all (select 2)`. What follows
	// the group is still this statement's, so `(select 1) for update` is read
	// as the locking read it is.
	if (head.text === "(") {
		const inner = classifyFrom(sql, head.start + 1, depth + 1);
		if (inner === "write") return "write";
		return bodyWrites(sql, skipParens(sql, head.start)) ? "write" : inner;
	}
	return "write";
};

const classifyExplain = (
	sql: string,
	at: number,
	depth: number,
): StatementClass => {
	let cursor = at;
	for (;;) {
		const token = nextToken(sql, cursor);
		// `explain` with nothing after it is postgres' syntax error to report.
		if (token === null) return "explain";
		if (token.text === "(") {
			cursor = skipParens(sql, token.start);
			continue;
		}
		if (EXPLAIN_WORDS.has(token.text)) {
			cursor = token.end;
			continue;
		}
		break;
	}
	// Explaining a write is still a write: postgres' read-only transaction
	// refuses `explain analyze update …`, which executes the statement.
	return classifyFrom(sql, cursor, depth + 1) === "write" ? "write" : "explain";
};

/**
 * Walk the CTE list and classify the statement it is attached to.
 *
 * `WITH [RECURSIVE] name [(cols)] AS [NOT] [MATERIALIZED] ( body ) [, …] stmt`.
 * Each body is classified in its own right, because a data-modifying CTE
 * (`with d as (delete … returning *) select * from d`) writes even though the
 * outer statement selects. A shape the walker does not recognize classifies as
 * `write`: the console refuses what it cannot read rather than guessing.
 */
const classifyWith = (
	sql: string,
	at: number,
	depth: number,
): StatementClass => {
	let cursor = at;
	const recursive = nextToken(sql, cursor);
	if (recursive !== null && recursive.text === "RECURSIVE") {
		cursor = recursive.end;
	}

	for (;;) {
		const name = nextToken(sql, cursor);
		if (name === null) return "write";
		cursor = name.end;

		let head = nextToken(sql, cursor);
		if (head === null) return "write";
		if (head.text === "(") {
			// The CTE's column list.
			cursor = skipParens(sql, head.start);
			head = nextToken(sql, cursor);
			if (head === null) return "write";
		}
		if (head.text !== "AS") return "write";
		cursor = head.end;

		for (;;) {
			const modifier = nextToken(sql, cursor);
			if (modifier === null) return "write";
			if (modifier.text === "NOT" || modifier.text === "MATERIALIZED") {
				cursor = modifier.end;
				continue;
			}
			if (modifier.text !== "(") return "write";
			if (classifyFrom(sql, modifier.start + 1, depth + 1) === "write") {
				return "write";
			}
			cursor = skipParens(sql, modifier.start);
			break;
		}

		// Either the next CTE, or the main statement — with `SEARCH …` / `CYCLE
		// …` clauses skipped, since neither carries a statement keyword.
		let separated = false;
		while (!separated) {
			const token = nextToken(sql, cursor);
			if (token === null) return "write";
			if (token.text === ",") {
				cursor = token.end;
				separated = true;
				continue;
			}
			if (token.text === "(") {
				// At this position the group can BE the main statement: the
				// grammar is `with_clause select_clause`, and a `select_clause`
				// may be `select_with_parens` — postgres runs both
				// `with a as (…) (select 2)` and
				// `with a as (…) (select 1) union (select 2)`. Classified as one
				// rather than assumed to be one: a group that does not read is
				// skipped exactly as before, which is what keeps a SEARCH or
				// CYCLE column list — never a read — on the old path.
				const group = classifyFrom(sql, token.start, depth + 1);
				if (group !== "write") return group;
				cursor = skipParens(sql, token.start);
				continue;
			}
			if (MAIN_KEYWORDS.has(token.text)) {
				return classifyFrom(sql, token.start, depth + 1);
			}
			cursor = token.end;
		}
	}
};

/**
 * Name what a statement is, from its leading keyword with comments and
 * whitespace stripped. See the module header: this decides the quality of a
 * refusal, not whether a write can reach the database.
 */
export const classifyStatement = (sql: string): StatementClass =>
	classifyFrom(sql, 0, 0);

/** The statement's first bare word, so a refusal can quote what it saw. */
export const leadingKeyword = (sql: string): string =>
	nextToken(sql, 0)?.text ?? "";

/** What one DML statement does, and to which tables. */
type DmlInfo = { kind: WriteKind; tables: string[] };

/**
 * One identifier as a preview names it: a bare word lowercased — an
 * unquoted postgres name folds to lowercase however it was typed — or a
 * quoted identifier's own text minus its quotes, with a doubled quote
 * folded back to the one character it escapes. `nextToken` reports a
 * whole quoted run as one token, so the slice below cannot walk past the
 * name into what follows it.
 */
const identifierOf = (
	sql: string,
	token: Token,
): { name: string; end: number } | null => {
	if (token.text === '"') {
		const inner = sql.slice(token.start + 1, token.end - 1);
		return { name: inner.replaceAll('""', '"'), end: token.end };
	}
	if (isWordStart(sql[token.start] ?? "")) {
		return { name: token.text.toLowerCase(), end: token.end };
	}
	return null;
};

/**
 * The relation a DML statement names, with any schema qualifiers. Each
 * part quotes separately, so `App."Notes"` keeps its case exactly where it
 * was quoted and nowhere else.
 */
const targetName = (
	sql: string,
	at: number,
): { name: string; end: number } | null => {
	const head = nextToken(sql, at);
	if (head === null) return null;
	const first = identifierOf(sql, head);
	if (first === null) return null;
	let name = first.name;
	let cursor = first.end;
	for (;;) {
		const dot = nextToken(sql, cursor);
		if (dot === null || dot.text !== ".") return { name, end: cursor };
		const part = nextToken(sql, dot.end);
		if (part === null) return null;
		const piece = identifierOf(sql, part);
		if (piece === null) return null;
		name = `${name}.${piece.name}`;
		cursor = piece.end;
	}
};

/**
 * `INSERT INTO name [(columns)] …`. The parse stops at the name: the
 * column list that may follow is not a second target, and everything
 * after it — values, query, `on conflict` — leaves the target alone.
 */
const insertInfo = (sql: string, at: number): DmlInfo | null => {
	const into = nextToken(sql, at);
	if (into === null || into.text !== "INTO") return null;
	const target = targetName(sql, into.end);
	return target === null ? null : { kind: "insert", tables: [target.name] };
};

/**
 * `UPDATE [ONLY] name …`, where `ONLY` opts out of inheriting children.
 * The verb is already consumed: `at` sits on `ONLY` or the target.
 */
const updateInfo = (sql: string, at: number): DmlInfo | null => {
	const head = nextToken(sql, at);
	if (head === null) return null;
	const target = targetName(sql, head.text === "ONLY" ? head.end : head.start);
	return target === null ? null : { kind: "update", tables: [target.name] };
};

/** `DELETE FROM [ONLY] name …`, same shape as an update's target. */
const deleteInfo = (sql: string, at: number): DmlInfo | null => {
	const from = nextToken(sql, at);
	if (from === null || from.text !== "FROM") return null;
	const head = nextToken(sql, from.end);
	if (head === null) return null;
	const target = targetName(sql, head.text === "ONLY" ? head.end : head.start);
	return target === null ? null : { kind: "delete", tables: [target.name] };
};

/**
 * Walk a `WITH` list to the statement it is attached to, and parse THAT:
 * the main statement is what the document does, so it — not the CTEs
 * feeding it — is what a preview names. A data-modifying CTE under a
 * reading main statement walks to a read and returns null, keeping
 * today's refusal: this phase confirms plain DML, not writes smuggled
 * through a CTE. A DML main statement with writing CTEs runs them with
 * it, and the statement's own text — which a preview shows verbatim —
 * stays the truth of what it does.
 */
const dmlInfoWith = (sql: string, at: number): DmlInfo | null => {
	let cursor = at;
	const recursive = nextToken(sql, cursor);
	if (recursive !== null && recursive.text === "RECURSIVE") {
		cursor = recursive.end;
	}

	for (;;) {
		const name = nextToken(sql, cursor);
		if (name === null) return null;
		cursor = name.end;

		let head = nextToken(sql, cursor);
		if (head === null) return null;
		if (head.text === "(") {
			// The CTE's column list.
			cursor = skipParens(sql, head.start);
			head = nextToken(sql, cursor);
			if (head === null) return null;
		}
		if (head.text !== "AS") return null;
		cursor = head.end;

		for (;;) {
			const modifier = nextToken(sql, cursor);
			if (modifier === null) return null;
			if (modifier.text === "NOT" || modifier.text === "MATERIALIZED") {
				cursor = modifier.end;
				continue;
			}
			if (modifier.text !== "(") return null;
			cursor = skipParens(sql, modifier.start);
			break;
		}

		// Another CTE, or the main statement. `SEARCH …`/`CYCLE …` clauses
		// in between carry no statement keyword, and a parenthesised group
		// here is a main statement only a select clause can be — never DML
		// — so it is skipped rather than parsed.
		let separated = false;
		while (!separated) {
			const token = nextToken(sql, cursor);
			if (token === null) return null;
			if (token.text === ",") {
				cursor = token.end;
				separated = true;
				continue;
			}
			if (token.text === "(") {
				cursor = skipParens(sql, token.start);
				continue;
			}
			if (token.text === "INSERT") return insertInfo(sql, token.end);
			if (token.text === "UPDATE") return updateInfo(sql, token.end);
			if (token.text === "DELETE") return deleteInfo(sql, token.end);
			// A reading main statement, or `MERGE`: not DML this phase runs.
			if (MAIN_KEYWORDS.has(token.text)) return null;
			cursor = token.end;
		}
	}
};

const dmlInfoFrom = (sql: string, at: number): DmlInfo | null => {
	const head = nextToken(sql, at);
	if (head === null) return null;
	if (head.text === "INSERT") return insertInfo(sql, head.end);
	if (head.text === "UPDATE") return updateInfo(sql, head.end);
	if (head.text === "DELETE") return deleteInfo(sql, head.end);
	if (head.text === "WITH") return dmlInfoWith(sql, head.end);
	return null;
};

/**
 * What a write-classified statement is when it is DML this phase runs —
 * its kind and its target tables — or null when it is anything else: DDL,
 * transaction control, a locking read, EXPLAIN of a write. Those keep the
 * old refusal, so the run set and the refused set stay the two the spec
 * names. Parsed with the tokenizer rather than matched against text, for
 * the classifier's own reason: an `update` inside a string or a comment
 * is not a verb.
 */
export const dmlInfo = (sql: string): DmlInfo | null => dmlInfoFrom(sql, 0);

/**
 * One cursor name for the whole run: each statement declares it, drains it and
 * closes it before the next one, so two statements never hold cursors at once.
 */
const CURSOR = '"senly_studio_cursor"';

/**
 * Both facts the run needs about the connection it was handed, in one round
 * trip taken BEFORE anything is sent: the backend a cancel would signal, and
 * proof that no transaction was already open on it.
 */
const SESSION_PROBE = `select pg_backend_pid() as pid, ${OWN_TRANSACTION_COLUMN}`;

const backendPidSchema = z.object({ pid: z.number().int() });

/** The run's own backend, or null when the driver answered something else. */
const backendPid = (result: SqlStatementResult): number | null => {
	const parsed = backendPidSchema.safeParse(result.rows[0]);
	return parsed.success ? parsed.data.pid : null;
};

/**
 * The run's byte budget, spent across the whole document rather than per
 * statement: the connector holds every statement's rows at once and serializes
 * them as one body, so per-statement caps would multiply by the statement
 * count instead of bounding anything.
 */
type ByteLedger = {
	/** Charge `cost`, or report that it does not fit and charge nothing. */
	take(cost: number): boolean;
};

const byteLedger = (budget: number): ByteLedger => {
	let left = budget;
	return {
		take: (cost) => {
			if (cost > left) return false;
			left -= cost;
			return true;
		},
	};
};

/**
 * Column names in output order. `pg` reports them on `fields`; kysely's
 * connection returns rows only, so the first row's keys are the fallback.
 *
 * Known limitation: `pg` builds row objects, so two output columns with the
 * same name collapse to one key and the second repeats the first's value.
 * `fields` still reports both, so the column count is right. Fixing it needs
 * `rowMode: "array"`, which the shared executor shape cannot express.
 */
const columnsOf = (result: SqlStatementResult): string[] => {
	if (result.fields.length > 0) return result.fields.map((field) => field.name);
	const first = result.rows[0];
	return first === undefined ? [] : Object.keys(first);
};

const encodeRow = (
	row: Record<string, unknown>,
	columns: readonly string[],
): CellValue[] => columns.map((column) => encodeCell(row[column]));

const locate = (split: SplitStatement, index: number): StatementLocation => ({
	index,
	startLine: split.startLine,
	endLine: split.endLine,
});

/** A page of rows after both caps have had their say. */
type EncodedPage = {
	rows: CellValue[][];
	truncatedBy: "rows" | "bytes" | undefined;
};

/**
 * Encode driver rows, stopping at whichever cap bites first.
 *
 * Each row is PRICED from the driver's own values before any of it is built,
 * so a row that does not fit the budget is never encoded: that is what bounds
 * what the connector allocates, rather than reporting on it once the memory is
 * already spent. `limit` is the row cap where there is one — the text plan
 * below has none — and `rows` may hold the one row past it that proves more
 * existed, which is dropped and never counted.
 */
const encodePage = (
	rows: readonly Record<string, unknown>[],
	columns: readonly string[],
	ledger: ByteLedger,
	limit: number,
): EncodedPage => {
	const capped = rows.length > limit;
	const last = capped ? limit : rows.length;
	const kept: CellValue[][] = [];
	for (let index = 0; index < last; index += 1) {
		const row = rows[index];
		if (row === undefined) break;
		// `[…]` plus a separator per cell: the accounting `cellCost` does.
		let cost = 2;
		for (const column of columns) cost += cellCost(row[column]) + 1;
		if (!ledger.take(cost)) return { rows: kept, truncatedBy: "bytes" };
		kept.push(encodeRow(row, columns));
	}
	return { rows: kept, truncatedBy: capped ? "rows" : undefined };
};

/**
 * Rows come back through a cursor, not the bare statement.
 *
 * The cap has to bite without materializing the result: `select * from events`
 * would otherwise buffer every row in the connector before we threw them away.
 * The run is already inside a transaction, which is what `declare … cursor`
 * requires, so one `fetch forward <limit + 1>` reads at most one row past the
 * cap — and that row's existence IS how we know more rows existed. It is
 * dropped, never counted, and nothing beyond it is ever read.
 *
 * The statement text is interpolated because a cursor's query cannot be a bound
 * parameter. `splitStatements` has already stripped the trailing `;`, so the
 * interpolation cannot end the `declare`, and the text is the user's own SQL
 * running inside `begin read only` — there is nothing to inject that they could
 * not have typed directly.
 */
const rowsResult = async (input: {
	statement: SqlStatement;
	split: SplitStatement;
	index: number;
	rowLimit: number;
	ledger: ByteLedger;
	started: number;
}): Promise<StatementResult> => {
	await input.statement(
		`declare ${CURSOR} no scroll cursor for ${input.split.sql}`,
		[],
	);
	try {
		const page = await input.statement(
			`fetch forward ${input.rowLimit + 1} from ${CURSOR}`,
			[],
		);
		const columns = columnsOf(page);
		const encoded = encodePage(
			page.rows,
			columns,
			input.ledger,
			input.rowLimit,
		);
		return {
			...locate(input.split, input.index),
			sql: input.split.sql,
			kind: "rows",
			columns,
			rows: encoded.rows,
			rowCount: encoded.rows.length,
			truncated: encoded.truncatedBy !== undefined,
			truncatedBy: encoded.truncatedBy,
			tookMs: elapsedSince(input.started),
		};
	} finally {
		// A failed fetch has already aborted the transaction, so the close fails
		// too; the rollback is what actually releases the cursor.
		await input.statement(`close ${CURSOR}`, []).catch(() => undefined);
	}
};

/**
 * An EXPLAIN runs as the caller wrote it — no cursor, because `declare … cursor
 * for explain …` is not a query — and carries its plan as the single cell of a
 * single row.
 *
 * `explain (format json)` answers one JSON value, which is the plan the tree
 * view reads. The text format answers a row per plan line, which is a rows page
 * and is labelled as one rather than dressed up as a plan.
 */
const explainResult = async (input: {
	statement: SqlStatement;
	split: SplitStatement;
	index: number;
	ledger: ByteLedger;
	started: number;
}): Promise<StatementResult> => {
	const result = await input.statement(input.split.sql, []);
	const columns = columnsOf(result);
	const column = columns[0];
	const payload =
		result.rows.length === 1 && column !== undefined
			? result.rows[0]?.[column]
			: undefined;
	const at = locate(input.split, input.index);
	// Priced before it is parsed, like every other value the run carries:
	// `parseExplainJson` builds a normalized copy of whatever the plan column
	// holds, and a plan too large to carry must not be copied first to find
	// that out. A plan is one indivisible cell, so it is refused rather than
	// truncated — half a plan is not a plan.
	if (payload !== undefined && !input.ledger.take(cellCost(payload))) {
		throw new StudioDatabaseError(
			"query_failed",
			`the plan does not fit what is left of the run's ${QUERY_BYTES_MAX} byte budget.`,
			at,
		);
	}
	// The payload is whatever the driver put in the plan column, so it is
	// decoded rather than asserted: `parseExplainJson` rejects anything that is
	// not a plan, and `kind: "explain"` therefore always means the cell holds a
	// validated node array.
	let nodes: ExplainNode[];
	try {
		nodes = parseExplainJson(payload);
	} catch (cause) {
		// Only a payload proven not to be a plan becomes a rows page. Every
		// other refusal — a plan nested past the depth the console reads above
		// all — is the statement's error and has to reach the reader as one:
		// downgrading it would answer a sentence about an unreadable plan with
		// the unreadable plan, as one JSON cell in the results grid.
		if (!(cause instanceof ExplainNotAPlanError)) throw cause;
		// Text-format EXPLAIN. Hand back the plan the way psql prints it rather
		// than an error about a shape the user never asked for.
		//
		// Deliberately not capped at `rowLimit`, as a decision rather than an
		// omission. The row cap exists because `select * from events` gives no
		// signal of its size; a plan's length is set by the query the
		// developer just wrote, not by the table's contents. A cap here would
		// also bound only the format the console never generates — the EXPLAIN
		// button asks for `format json`, whose entire plan is one cell — so the
		// same plan would be refusable in one format and whole in the other.
		// And a truncated text plan misleads in a way a truncated page of rows
		// does not: the lines dropped are the trailing `Planning Time:` and
		// `Execution Time:` ones people read first.
		//
		// The run's byte budget still applies, because that one bounds memory
		// rather than length, and no format is exempt from it.
		const encoded = encodePage(
			result.rows,
			columns,
			input.ledger,
			result.rows.length,
		);
		return {
			...at,
			sql: input.split.sql,
			kind: "rows",
			columns,
			rows: encoded.rows,
			rowCount: encoded.rows.length,
			truncated: encoded.truncatedBy !== undefined,
			truncatedBy: encoded.truncatedBy,
			tookMs: elapsedSince(input.started),
		};
	}
	return {
		...at,
		sql: input.split.sql,
		kind: "explain",
		columns: ["plan"],
		rows: [[nodes]],
		rowCount: 1,
		truncated: false,
		tookMs: elapsedSince(input.started),
	};
};

const runStatement = async (input: {
	statement: SqlStatement;
	split: SplitStatement;
	index: number;
	kind: StatementKind;
	rowLimit: number;
	ledger: ByteLedger;
}): Promise<StatementResult> => {
	const started = performance.now();
	if (input.kind === "empty") {
		return {
			...locate(input.split, input.index),
			sql: input.split.sql,
			kind: "empty",
			columns: [],
			rows: [],
			rowCount: 0,
			truncated: false,
			tookMs: elapsedSince(started),
		};
	}
	if (input.kind === "explain") {
		return explainResult({
			statement: input.statement,
			split: input.split,
			index: input.index,
			ledger: input.ledger,
			started,
		});
	}
	return rowsResult({
		statement: input.statement,
		split: input.split,
		index: input.index,
		rowLimit: input.rowLimit,
		ledger: input.ledger,
		started,
	});
};

/**
 * Cancel the run's own backend from a SECOND connection: the session's
 * connection is busy inside the statement being stopped, so the request has to
 * arrive out of band. `pg_cancel_backend` sends postgres' own cancel signal —
 * the statement ends with SQLSTATE 57014, the transaction rolls back, and the
 * pooled connection goes back usable.
 *
 * Destroying the client instead (data-peek's `release(true)`,
 * apps/desktop/src/main/query-tracker.ts:53-106) would also stop the statement,
 * but the pool belongs to the app Studio booted, not to Studio: dropping a
 * connection out from under it is a cost a read-only console has no right to
 * impose. The cancelling connection comes from that same pool, so it runs as
 * the same role and needs no `pg_signal_backend` grant.
 */
const cancelBackend = async (
	executor: SqlExecutor,
	pid: number | null,
	live: () => boolean,
): Promise<void> => {
	if (pid === null) return;
	// Best effort by design: the run's own error path is what answers the
	// caller, and `statement_timeout` is the backstop if this never lands.
	await executor
		.session(async (statement) => {
			// Checked HERE, with the connection already in hand, because the
			// acquisition is the part that blocks: it comes from the app's own
			// pool, and a busy pool makes it wait exactly when a cancel is
			// wanted. `pid` names a PHYSICAL connection, not a run — if the run
			// has meanwhile timed out, rolled back and released, that backend
			// belongs to the app again, and cancelling it would kill the app's
			// own unrelated statement. On a pool of one it would be worse than
			// that: the cancel would acquire the very connection the run just
			// released and cancel itself.
			//
			// Awaiting the cancel inside the run's session instead would close
			// the same window and deadlock doing it: the run cannot release its
			// connection until its callback returns, and the callback would be
			// waiting for a connection the pool cannot give it.
			if (!live()) return;
			await statement("select pg_cancel_backend($1)", [pid]);
		})
		.catch(() => undefined);
};

/**
 * A cancelled statement and one that blew `statement_timeout` both arrive as
 * SQLSTATE 57014, so `toDatabaseError` reports both as `timeout`. The run's own
 * signal is the discriminator: only `/cancel` for THIS runId aborts it. A
 * cancel landing in the same millisecond as the timeout reads as a cancel — the
 * caller asked for one and got one.
 */
const asRunError = (
	cause: unknown,
	at: StatementLocation,
	total: number,
	signal: AbortSignal,
	/** The run budget that ran out, or null while it still had room. */
	expired: number | null,
): StudioDatabaseError => {
	if (signal.aborted) {
		return new StudioDatabaseError(
			"cancelled",
			`the run was cancelled during statement ${at.index + 1} of ${total}.`,
			at,
		);
	}
	const mapped = toDatabaseError(cause);
	// Both budgets end a statement as 57014, so the one that ran out is what
	// tells the reader which number to change: the statement's `timeoutMs`, or
	// nothing they can change at all.
	if (mapped.code === "timeout" && expired !== null) {
		return new StudioDatabaseError(
			"timeout",
			`the run passed its ${expired} ms budget during statement ${at.index + 1} of ${total}; a console run holds one of the app's connections, so it is bounded whatever its statements ask for.`,
			at,
		);
	}
	return new StudioDatabaseError(
		mapped.code,
		`statement ${at.index + 1} of ${total} failed: ${mapped.message}`,
		at,
	);
};

/** What every write refusal ends with: the policy, not the diagnosis. */
const REFUSAL_POLICY =
	"the console runs reads and confirmed writes; everything else — DDL, transaction control, locking reads, SELECT … INTO — belongs outside it.";

/** The keyword of the statement an EXPLAIN explains, options list skipped. */
const explainedKeyword = (sql: string): string => {
	let cursor = nextToken(sql, 0)?.end ?? 0;
	for (;;) {
		const token = nextToken(sql, cursor);
		if (token === null) return "";
		if (token.text === "(") {
			cursor = skipParens(sql, token.start);
			continue;
		}
		if (EXPLAIN_WORDS.has(token.text)) {
			cursor = token.end;
			continue;
		}
		return token.text;
	}
};

/**
 * Say why a statement was refused, in a sentence that stays true for every
 * statement the classifier calls a write.
 *
 * A keyword is only worth quoting when it is a bare word the console does not
 * itself run. Two refusals lead with a word it does: `explain update …` leads
 * with EXPLAIN, so the explained statement's keyword is quoted instead — "starts
 * with EXPLAIN; the console runs EXPLAIN" would read as self-contradiction — and
 * `select … for update` leads with SELECT, where there is no offending word at
 * all, only a clause, so nothing is quoted.
 */
const refusal = (sql: string, index: number): string => {
	const head = leadingKeyword(sql);
	const explains = head === "EXPLAIN";
	const keyword = explains ? explainedKeyword(sql) : head;
	const quotable =
		/^[A-Z]+$/.test(keyword) &&
		!READ_KEYWORDS.has(keyword) &&
		keyword !== "WITH" &&
		keyword !== "EXPLAIN";
	if (!quotable) {
		const subject = explains
			? "explains a statement the console cannot run"
			: "is not a read the console can run";
		return `statement ${index + 1} ${subject}; ${REFUSAL_POLICY}`;
	}
	const verb = explains ? "explains" : "starts with";
	return `statement ${index + 1} ${verb} \`${keyword}\`; ${REFUSAL_POLICY}`;
};

/** How long a write confirmation lives: five minutes, then a fresh preview. */
export const CONFIRMATION_TTL_MS = 300_000;

/**
 * Outstanding confirmations one store holds at most. No human holds this
 * many at once — the cap exists for a script previewing in a loop, and the
 * eviction it triggers costs that script its own oldest token, never a
 * reader a yes it was about to send.
 */
export const CONFIRMATIONS_MAX = 256;

/**
 * One issued confirmation. `sql` is not the document: it is the sha256 of
 * it, so the store never holds statement text — the discipline the journal
 * keeps — while the token still binds to the exact text confirmed.
 */
export type ConfirmationEntry = {
	sql: string;
	schemaHash: string;
	expiresAt: number;
};

/** Issued-but-unconsumed confirmations, keyed by token. */
export type ConfirmationMap = Map<string, ConfirmationEntry>;

/**
 * Issue a confirmation for this document: a single-use token bound to the
 * document's whole text — the hash of it, not a per-statement bag, so
 * reordering the same statements cannot borrow one — and to the schema
 * hash the lane is serving now. Expired entries are swept here and
 * nowhere else: nothing else ever reads them, so the map stays bounded
 * by the TTL window and the cap.
 */
export const createConfirmation = (
	map: ConfirmationMap,
	documentSql: string,
	previewStatements: WritePreviewStatement[],
	schemaHash: string,
): WritePreview => {
	const token = randomUUID().replaceAll("-", "");
	const now = Date.now();
	for (const [issued, entry] of map) {
		if (entry.expiresAt <= now) map.delete(issued);
	}
	// Room past the cap comes from the oldest outstanding token, never
	// from refusing the issue: a reader previewing several documents at
	// once is legitimate, and a loop-script loses only its own backlog.
	// Maps iterate in issue order, so the first key is the oldest entry.
	for (const oldest of map.keys()) {
		if (map.size < CONFIRMATIONS_MAX) break;
		map.delete(oldest);
	}
	map.set(token, {
		sql: createHash("sha256").update(documentSql).digest("hex"),
		schemaHash,
		expiresAt: now + CONFIRMATION_TTL_MS,
	});
	return {
		statements: previewStatements,
		token,
		expiresAt: now + CONFIRMATION_TTL_MS,
	};
};

/**
 * Consume a confirmation. The entry dies on EVERY outcome — a token that
 * failed is as spent as one that ran, so nothing gets a second attempt on
 * one yes. An unknown token and an edited document are both `mismatch`,
 * which the caller answers with a fresh preview rather than an error: an
 * edited document is a new question, not a wrong answer.
 */
export const takeConfirmation = (
	map: ConfirmationMap,
	token: string,
	documentSql: string,
	schemaHash: string,
): "ok" | "expired" | "drift" | "mismatch" => {
	const entry = map.get(token);
	if (entry === undefined) return "mismatch";
	map.delete(token);
	if (Date.now() >= entry.expiresAt) return "expired";
	if (entry.sql !== createHash("sha256").update(documentSql).digest("hex")) {
		return "mismatch";
	}
	if (entry.schemaHash !== schemaHash) return "drift";
	return "ok";
};

/**
 * The schema hash a confirmation binds to: the lane's served hash, `""`
 * when there is no provider (the read path and the tests owe the handshake
 * nothing), and null when the lane has never served a schema — a cold
 * lane cannot honestly confirm a write against a snapshot it cannot name,
 * so its writes are refused rather than bound to nothing.
 */
const servedSchemaHash = (
	provider: (() => string) | undefined,
): string | null => {
	if (provider === undefined) return "";
	try {
		return provider();
	} catch {
		return null;
	}
};

/**
 * Confirmations for callers that bring no map of their own. A lane
 * threads its own in — entries should live as long as the lane does, not
 * as long as one call — and the fallback keeps the handshake working for
 * callers with no lane state behind them.
 */
const fallbackConfirmations: ConfirmationMap = new Map();

/**
 * Run a console document: every statement sequentially, in document order,
 * on pinned connections. Reads run inside `begin read only` — one
 * transaction per maximal run of them; a confirmed write runs alone on its
 * own connection, in no transaction at all, so it autocommits the moment it
 * answers and a later failure leaves it applied.
 *
 * `statement_timeout` is per statement. A read's `set local` after `begin`
 * gives each one its own budget and still reverts with the transaction; a
 * write has no transaction to revert one, so its budget rides a
 * session-scoped `set statement_timeout` that a `finally` resets before the
 * connection goes back to the app's pool.
 *
 * A failing statement stops the document there. `queryResultSchema` has no
 * error channel, so the partial results ride the error itself
 * ({@link StudioDatabaseError.statements}): every statement that had already
 * answered, reads and writes, in document order.
 *
 * The per-statement budget is not the whole story, because the connections
 * the run pins belong to the app: {@link QUERY_RUN_TIMEOUT_MS} bounds the run
 * itself, expressed through the same `statement_timeout` so postgres stays
 * the thing that enforces it.
 */
export const runQuery = async (input: {
	executor: SqlExecutor;
	request: QueryRequest;
	signal: AbortSignal;
	/**
	 * Called synchronously at the instant the run stops being cancellable:
	 * every statement has answered and only `commit` is left. The lane drops
	 * its cancel entry here so `cancel` stops claiming a cancellation it has
	 * no way to deliver.
	 */
	onUncancellable?: () => void;
	/** The whole-run ceiling, clamped to the contract's. */
	runTimeoutMs?: number | undefined;
	/**
	 * The hash of the schema the connector is currently serving. Write
	 * confirmations are bound to it, so a document previewed against one
	 * schema cannot be confirmed after a migration moved the database under
	 * it. The default of no hash keeps the read path and the tests free of
	 * a dependency they do not exercise.
	 */
	schemaHashProvider?: () => string;
	/**
	 * The lane's confirmation store, so tokens live as long as the lane
	 * does rather than as long as one call. Absent, a module-local map
	 * stands in — enough for callers with no lane state of their own.
	 */
	confirmations?: ConfirmationMap;
	/**
	 * Set when the connector serves reads only. A write document is then
	 * refused before any handshake: there is nothing to confirm a write
	 * against on a connector that cannot run one.
	 */
	readOnly?: boolean;
}): Promise<QueryResult> => {
	const statements = splitStatements(input.request.sql);
	if (statements.length > QUERY_STATEMENTS_MAX) {
		throw new StudioDatabaseError(
			"too_many_statements",
			`this run holds ${statements.length} statements; the console runs at most ${QUERY_STATEMENTS_MAX} at a time.`,
		);
	}

	// A write the classifier names is DML this phase runs after a
	// confirmation; everything else it calls a write keeps today's refusal.
	// Both are still messages, not fences: the reads below run inside
	// `begin read only`, so a write the classifier MISSES is refused by
	// postgres there with SQLSTATE 25006 and rolled back.
	const classes = statements.map((split) => classifyStatement(split.sql));
	const writes = statements.flatMap((split, index) => {
		if (classes[index] !== "write") return [];
		const info = dmlInfo(split.sql);
		return info === null ? [] : [{ split, index, info }];
	});
	const refused = classes.indexOf("write");
	if (refused !== -1) {
		// Anything the parser cannot name — DDL, transaction control, a
		// locking read, EXPLAIN of a write — keeps today's refusal. The
		// statement it names is the first of THOSE, not the first write
		// the classifier saw: a DML statement before it is one this phase
		// previews and runs, and must not take its blame.
		const writeCount = classes.filter((kind) => kind === "write").length;
		const [firstWrite] = writes;
		if (firstWrite === undefined || writes.length !== writeCount) {
			const offender = statements.findIndex(
				(split, index) =>
					classes[index] === "write" && dmlInfo(split.sql) === null,
			);
			const split = statements[offender];
			throw new StudioDatabaseError(
				"write_statement",
				refusal(split?.sql ?? "", offender),
				split === undefined ? null : locate(split, offender),
			);
		}
		if (input.readOnly === true) {
			throw new StudioDatabaseError(
				"read_only_connector",
				"this connector serves reads only: its console cannot run a write document, and no confirmation changes that.",
				locate(firstWrite.split, firstWrite.index),
			);
		}
		const schemaHash = servedSchemaHash(input.schemaHashProvider);
		const firstAt = locate(firstWrite.split, firstWrite.index);
		if (schemaHash === null) {
			throw new StudioDatabaseError(
				"schema_drift",
				"this lane has not served a schema to confirm a write against; load the schema, then run the document again.",
				firstAt,
			);
		}
		const confirmations = input.confirmations ?? fallbackConfirmations;
		const previewStatements: WritePreviewStatement[] = writes.map(
			({ split, index, info }) => ({
				index,
				kind: info.kind,
				tables: info.tables,
				sql: split.sql,
			}),
		);
		const requireConfirmation = (): StudioDatabaseError =>
			new StudioDatabaseError(
				"confirmation_required",
				"this document writes; confirm it to run it.",
				firstAt,
				createConfirmation(
					confirmations,
					input.request.sql,
					previewStatements,
					schemaHash,
				),
			);

		const token = input.request.confirmationToken;
		if (token === undefined) throw requireConfirmation();
		const verdict = takeConfirmation(
			confirmations,
			token,
			input.request.sql,
			schemaHash,
		);
		if (verdict === "expired") {
			throw new StudioDatabaseError(
				"confirmation_expired",
				"this write confirmation is past its five minutes; run the document again to preview it afresh.",
				firstAt,
			);
		}
		if (verdict === "drift") {
			throw new StudioDatabaseError(
				"schema_drift",
				"the schema changed since this write was previewed; reload the schema, then run the document again.",
				firstAt,
			);
		}
		if (verdict === "mismatch") {
			// The document moved under the token — edited, or the token
			// already spent. The answer is the document's next preview, not
			// a complaint about a state the reader cannot see.
			throw requireConfirmation();
		}
	}

	// Confirmed writes execute here; a document with none of them never
	// reached a handshake, so what follows is the read-only run it always
	// was, plus the writes interleaved in their document positions.
	const budget = Math.max(
		1,
		Math.floor(
			Math.min(
				input.request.timeoutMs ?? QUERY_TIMEOUT_MS_DEFAULT,
				QUERY_TIMEOUT_MS_MAX,
			),
		),
	);
	// Floored as well as capped, exactly like the budget above: the wire schema
	// refuses a non-positive limit, but an in-process caller could otherwise
	// send `fetch forward 1` (a page that looks complete at zero rows) or a
	// negative count postgres rejects outright.
	const rowLimit = Math.min(
		Math.max(Math.floor(input.request.rowLimit ?? QUERY_ROWS_MAX), 1),
		QUERY_ROWS_MAX,
	);
	const runBudget = Math.max(
		1,
		Math.floor(
			Math.min(
				input.runTimeoutMs ?? QUERY_RUN_TIMEOUT_MS,
				QUERY_RUN_TIMEOUT_MS,
			),
		),
	);
	const ledger = byteLedger(QUERY_BYTES_MAX);
	const startedAll = performance.now();
	const deadline = startedAll + runBudget;
	const total = statements.length;
	const results: StatementResult[] = [];

	/** The cancel a statement never saw, in the same words for either kind. */
	const cancelledBefore = (at: StatementLocation): StudioDatabaseError =>
		new StudioDatabaseError(
			"cancelled",
			`the run was cancelled before statement ${at.index + 1} of ${total}.`,
			at,
		);

	/** The run's ceiling, hit between statements, for either kind. */
	const budgetSpent = (at: StatementLocation): StudioDatabaseError =>
		new StudioDatabaseError(
			"timeout",
			`the run passed its ${runBudget} ms budget before statement ${at.index + 1} of ${total}; a console run holds one of the app's connections, so it is bounded whatever its statements ask for.`,
			at,
		);

	/** Each write's parsed DML, by the statement index it belongs to. */
	const writeInfo = new Map(writes.map(({ index, info }) => [index, info]));

	/**
	 * One maximal run of reads, inside one `begin read only` exactly as the
	 * whole-document run always did. The results land in the shared array,
	 * so a walk that dies mid-document still knows what finished.
	 */
	const runReads = async (
		pending: Array<{ split: SplitStatement; index: number }>,
	): Promise<void> => {
		if (pending.length === 0) return;
		const own = await input.executor.session(async (statement) => {
			// Before the `begin`, and before the `try` that rolls back: both
			// orderings are the fix, not decoration. An app that returns a
			// connection to its pool without committing leaves the next
			// borrower inside its transaction, and `begin read only` does not
			// rescue that — postgres warns and applies the read-only option to
			// the transaction that is already open, so the run would be reading
			// inside the app's transaction and its `commit` would end it.
			// Refusing here leaves that transaction exactly as it was found:
			// nothing sent to it but this one read, no `begin`, and no
			// `rollback` of work that is not the run's to discard.
			const probe = await statement(SESSION_PROBE, []);
			if (!isOwnSession(probe.rows[0])) return false;
			const pid = backendPid(probe);
			await statement("begin read only", []);

			try {
				// `set local` reverts with the transaction, so the budget never
				// leaks onto a pooled connection the app reuses.
				let timeout = Math.min(budget, runBudget);
				await statement(`set local statement_timeout = ${timeout}`, []);

				let live = true;
				const onAbort = (): void => {
					void cancelBackend(input.executor, pid, () => live);
				};
				input.signal.addEventListener("abort", onAbort, { once: true });

				try {
					for (const { split, index } of pending) {
						const at = locate(split, index);
						if (input.signal.aborted) throw cancelledBefore(at);
						// The run's ceiling re-expressed as this statement's, so
						// the document cannot outlast it however its statements
						// are shaped. Re-sent only when it actually changes:
						// while the per-statement budget is the binding one, the
						// segment sends exactly the one `set local` it always did.
						const left = Math.floor(deadline - performance.now());
						const kind = classes[index] ?? "empty";
						if (left <= 0) throw budgetSpent(at);
						if (kind !== "empty" && Math.min(budget, left) !== timeout) {
							timeout = Math.min(budget, left);
							await statement(`set local statement_timeout = ${timeout}`, []);
						}
						try {
							results.push(
								await runStatement({
									statement,
									split,
									index,
									kind,
									rowLimit,
									ledger,
								}),
							);
						} catch (cause) {
							throw asRunError(
								cause,
								at,
								total,
								input.signal,
								performance.now() >= deadline ? runBudget : null,
							);
						}
					}
				} finally {
					// Removed here rather than after the commit, deliberately:
					// the listener's whole job is `pg_cancel_backend`, and a
					// commit is not a statement to cancel. Postgres may have
					// committed by the time the signal lands, leaving the caller
					// unable to tell which happened — harmless while the
					// transaction is read-only, a lie the moment it writes.
					//
					// `live` goes down in the same breath, and for the same
					// reason one statement further out: past this point the pid
					// is on its way back to the app, so a cancel already in
					// flight must not issue.
					live = false;
					input.signal.removeEventListener("abort", onAbort);
				}

				const last = pending[pending.length - 1];
				// The last instant a cancel still costs nothing: rolling back a
				// read-only transaction discards exactly as much as committing
				// it. A cancel that lands after this — on the FINAL segment —
				// sees no map entry and answers `cancelled: false`.
				if (last !== undefined && input.signal.aborted) {
					throw new StudioDatabaseError(
						"cancelled",
						`the run was cancelled after statement ${last.index + 1} of ${total}, before it committed.`,
						locate(last.split, last.index),
					);
				}
				// Only the document's last statement makes the run
				// uncancellable: a write still to come can be stopped before it
				// starts, and it moves the flag at its own completion instead.
				if (last !== undefined && last.index === total - 1) {
					input.onUncancellable?.();
				}
				await statement("commit", []);
				return true;
			} catch (cause) {
				await statement("rollback", []).catch(() => undefined);
				throw cause;
			} finally {
				// The segment's `set local` reverts with the transaction, but a
				// read-classified statement can smuggle a SESSION-scope GUC
				// through the fence — `select set_config('statement_timeout',
				// '0', false)` classifies as rows and postgres allows GUC
				// assignment inside `begin read only`, so the smuggled value
				// would survive the commit and ride the pooled connection to
				// every later borrower. After the commit or rollback, in
				// autocommit, the reset restores the pooled default. Re-arming
				// per statement is deliberately out of scope: a timeout defeated
				// inside its own segment harms that segment alone, and the run
				// deadline and /cancel still bound it.
				await statement("reset statement_timeout", []).catch(() => undefined);
			}
		});
		// Thrown out here, not inside the session: its own error path ends
		// the transaction it did not open — which on an inherited session is
		// the app's.
		if (!own) throw inheritedTransaction();
	};

	/**
	 * One confirmed write, alone on its own connection, in no transaction.
	 * Autocommit is the point: each write stands or falls by itself, so a
	 * mid-document failure leaves exactly the statements before it applied,
	 * and a cancel stops the document at a boundary instead of unwinding it.
	 */
	const runWrite = async (
		split: SplitStatement,
		index: number,
		info: DmlInfo,
	): Promise<void> => {
		const at = locate(split, index);
		// Before the session opens, unlike a read's in-transaction check:
		// there is nothing to open for a statement that will not run, and a
		// pooled connection is not the run's to hold for a cancelled one.
		if (input.signal.aborted) throw cancelledBefore(at);
		const left = Math.floor(deadline - performance.now());
		if (left <= 0) throw budgetSpent(at);
		const timeout = Math.min(budget, left);

		const own = await input.executor.session(async (statement) => {
			// The fence runs before a write too, for its own reason: a
			// transaction an app left open on this connection would swallow
			// the write into itself — one confirmed statement riding the
			// app's commit-or-rollback is exactly what the probe exists to
			// rule out.
			const probe = await statement(SESSION_PROBE, []);
			if (!isOwnSession(probe.rows[0])) return false;
			const pid = backendPid(probe);

			let live = true;
			const onAbort = (): void => {
				void cancelBackend(input.executor, pid, () => live);
			};
			input.signal.addEventListener("abort", onAbort, { once: true });
			try {
				try {
					// No transaction means no `set local` to revert with: the
					// budget rides the session and the `finally` below resets
					// it by hand. The driver shape exposes no per-query
					// timeout to use instead — `SqlStatement` is text and
					// parameters only.
					await statement(`set statement_timeout = ${timeout}`, []);
					const started = performance.now();
					const result = await statement(split.sql, []);
					// Autocommitted the moment it answered: nothing later in
					// this document is stoppable, so the listener comes off
					// before the result is even built.
					live = false;
					input.signal.removeEventListener("abort", onAbort);
					// The command tag's count, never the RETURNING rows: they
					// are different facts, and a driver reporting no tag
					// answers zero rather than a guess dressed up as a count.
					const tag = result.affectedCount;
					const applied = typeof tag === "number" ? tag : 0;
					const columns = columnsOf(result);
					const encoded = encodePage(result.rows, columns, ledger, rowLimit);
					results.push({
						...at,
						sql: split.sql,
						kind: "write",
						write: { kind: info.kind, tables: info.tables, applied },
						columns,
						rows: encoded.rows,
						rowCount: encoded.rows.length,
						truncated: encoded.truncatedBy !== undefined,
						truncatedBy: encoded.truncatedBy,
						tookMs: elapsedSince(started),
					});
				} catch (cause) {
					throw asRunError(
						cause,
						at,
						total,
						input.signal,
						performance.now() >= deadline ? runBudget : null,
					);
				}
				// A document ending here has nothing left to stop: the write
				// already committed, so the lane's cancel entry goes now —
				// before the reset, which is bookkeeping no cancel has a
				// claim on.
				if (index === total - 1) input.onUncancellable?.();
			} finally {
				// Sent even when the write failed: the connection returns to
				// the app's pool either way, and the budget must not ride
				// along on it.
				await statement("reset statement_timeout", []).catch(() => undefined);
				input.signal.removeEventListener("abort", onAbort);
			}
			return true;
		});
		// Same place as the reads' refusal, for the same reason.
		if (!own) throw inheritedTransaction();
	};

	// Document order, kept by walking once: reads collect into the pending
	// segment, a write flushes it first so no read runs past the write's
	// effects, and the tail flush carries whatever the document ends on.
	let pending: Array<{ split: SplitStatement; index: number }> = [];
	try {
		for (const [index, split] of statements.entries()) {
			if (classes[index] !== "write") {
				pending.push({ split, index });
				continue;
			}
			await runReads(pending);
			pending = [];
			const info = writeInfo.get(index);
			if (info === undefined) {
				// Unreachable past the handshake, which refused any write it
				// could not parse — kept because a map lookup is not a proof.
				throw new StudioDatabaseError(
					"write_statement",
					refusal(split.sql, index),
					locate(split, index),
				);
			}
			await runWrite(split, index, info);
		}
		await runReads(pending);
	} catch (cause) {
		// A document that died mid-way carries what it finished — reads and
		// writes alike, in document order — so the caller can show what did
		// run rather than only what did not.
		if (cause instanceof StudioDatabaseError && results.length > 0) {
			throw new StudioDatabaseError(
				cause.code,
				cause.message,
				cause.statement,
				cause.preview ?? undefined,
				[...results],
			);
		}
		throw cause;
	}

	return { statements: results, totalMs: elapsedSince(startedAll) };
};
