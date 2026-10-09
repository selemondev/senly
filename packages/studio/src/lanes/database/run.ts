/**
 * The splitter is a Postgres-only reduction of data-peek's splitter
 * (apps/desktop/src/main/lib/sql-parser.ts, MIT, Copyright (c) 2024 Rohith Gilla).
 * `classifyStatement` only shapes messages: reads run inside `begin read only`, so Postgres refuses any write it misses (SQLSTATE 25006).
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

export type StatementClass = StatementKind | "write";

const isSpace = (char: string): boolean =>
	char === " " ||
	char === "\n" ||
	char === "\r" ||
	char === "\t" ||
	char === "\f" ||
	char === "\v";

/** Postgres treats non-ASCII characters as letters in unquoted identifiers, so `café` is one word. */
const isWordStart = (char: string): boolean =>
	(char >= "a" && char <= "z") ||
	(char >= "A" && char <= "Z") ||
	char === "_" ||
	char >= "\u0080";

const isDigit = (char: string): boolean => char >= "0" && char <= "9";

const isWordChar = (char: string): boolean =>
	isWordStart(char) || isDigit(char);

/** Only `E'…'` strings take backslash escapes, because Postgres runs with `standard_conforming_strings = on`. */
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

/** A tag follows identifier rules, so `$1` is a bind parameter and does not swallow the rest of the document. */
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
 * Returns -1 for ordinary text. An unterminated run consumes the rest of the document,
 * so Postgres reports the syntax error where the user typed it.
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

/** Drops empty statements; a leading comment belongs to the statement it introduces, the unit the editor underlines. */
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

/** Skips whitespace and comments; a quoted run reports its opening character with `end` past the whole run, so no scan walks into it. */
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
 * True when `SELECT … INTO` or a `FOR UPDATE`-style lock sits in this body, past the keyword a plain check sees.
 * Parenthesised groups are skipped, and the scan stops at the `)` that closes a CTE or set-operation branch.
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
	// `(select 1) union all (select 2)`: what follows the group is still this statement, so `(select 1) for update` is a locking read.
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
	// `explain analyze update …` executes the write, so explaining a write is a write.
	return classifyFrom(sql, cursor, depth + 1) === "write" ? "write" : "explain";
};

/**
 * Classifies each CTE body too, because a data-modifying CTE writes even under an outer select.
 * An unrecognized shape classifies as `write`, so the console refuses what it cannot read.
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

		// Next CTE or the main statement; `SEARCH` and `CYCLE` clauses carry no statement keyword and are skipped.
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
				// Postgres runs `with a as (…) (select 2)`, so a group here can be the main statement; a SEARCH or CYCLE column list is skipped.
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

/** Names a statement for refusal messages; it is not what stops a write reaching the database. */
export const classifyStatement = (sql: string): StatementClass =>
	classifyFrom(sql, 0, 0);

/** The statement's first bare word, so a refusal can quote what it saw. */
export const leadingKeyword = (sql: string): string =>
	nextToken(sql, 0)?.text ?? "";

type DmlInfo = { kind: WriteKind; tables: string[] };

/** Folds identifiers as Postgres does: bare words lowercase, quoted ones keep their text with `""` unescaped. */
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

/** Each part quotes separately, so `App."Notes"` keeps its case only where it was quoted. */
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

/** Stops at the target name; the column list and everything after it leave the target alone. */
const insertInfo = (sql: string, at: number): DmlInfo | null => {
	const into = nextToken(sql, at);
	if (into === null || into.text !== "INTO") return null;
	const target = targetName(sql, into.end);
	return target === null ? null : { kind: "insert", tables: [target.name] };
};

/** `at` sits after the verb, on `ONLY` or the target. */
const updateInfo = (sql: string, at: number): DmlInfo | null => {
	const head = nextToken(sql, at);
	if (head === null) return null;
	const target = targetName(sql, head.text === "ONLY" ? head.end : head.start);
	return target === null ? null : { kind: "update", tables: [target.name] };
};

const deleteInfo = (sql: string, at: number): DmlInfo | null => {
	const from = nextToken(sql, at);
	if (from === null || from.text !== "FROM") return null;
	const head = nextToken(sql, from.end);
	if (head === null) return null;
	const target = targetName(sql, head.text === "ONLY" ? head.end : head.start);
	return target === null ? null : { kind: "delete", tables: [target.name] };
};

/** Parses the main statement, which is what a preview names; a writing CTE under a reading main statement returns null and stays refused. */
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

		// Skip `SEARCH`/`CYCLE` clauses and parenthesised groups: a group here can only be a select, never DML.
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
			// A reading main statement, or `MERGE`: not DML the console runs.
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

/** Kind and targets of DML the console runs, or null for anything else (DDL, transaction control, locking reads, EXPLAIN of a write). */
export const dmlInfo = (sql: string): DmlInfo | null => dmlInfoFrom(sql, 0);

/** Each statement closes the cursor before the next declares it, so one name serves the whole run. */
const CURSOR = '"senly_studio_cursor"';

/** One round trip before anything is sent: the backend pid a cancel signals, and proof no transaction was already open. */
const SESSION_PROBE = `select pg_backend_pid() as pid, ${OWN_TRANSACTION_COLUMN}`;

const backendPidSchema = z.object({ pid: z.number().int() });

/** Keyed by name, which is safe because the probe chose distinct column names. */
const probeRow = (result: SqlStatementResult): Record<string, unknown> => {
	const row = result.rows[0] ?? [];
	return Object.fromEntries(
		result.fields.map((field, index) => [field.name, row[index]]),
	);
};

/** The run's own backend, or null when the driver answered something else. */
const backendPid = (row: Record<string, unknown>): number | null => {
	const parsed = backendPidSchema.safeParse(row);
	return parsed.success ? parsed.data.pid : null;
};

/** Spent across the whole document, because the connector serializes every statement's rows as one body. */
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

const columnsOf = (result: SqlStatementResult): string[] =>
	result.fields.map((field) => field.name);

/** Date and time oids the result header names; other types stay untyped so no column wears an "unknown" badge. */
const TYPE_NAMES: Record<number, string> = {
	1082: "date",
	1114: "timestamp",
	1184: "timestamptz",
};

/** Drivers that report no type oid (kysely) fall back to the values: an all-Date column is a "timestamp". */
const columnTypesOf = (result: SqlStatementResult): (string | null)[] =>
	result.fields.map((field, index) => {
		if (field.dataTypeID !== undefined) {
			const named = TYPE_NAMES[field.dataTypeID];
			if (named !== undefined) return named;
		}
		let seen = false;
		for (const row of result.rows) {
			const value = row[index];
			if (value === null || value === undefined) continue;
			if (!(value instanceof Date)) return null;
			seen = true;
		}
		return seen ? "timestamp" : null;
	});

const encodeRow = (row: readonly unknown[]): CellValue[] =>
	row.map((value) => encodeCell(value));

const locate = (split: SplitStatement, index: number): StatementLocation => ({
	index,
	startLine: split.startLine,
	endLine: split.endLine,
});

type EncodedPage = {
	rows: CellValue[][];
	truncatedBy: "rows" | "bytes" | undefined;
};

/** Prices each row before encoding it, so a row past the byte budget is never built; the probe row past `limit` is dropped. */
const encodePage = (
	rows: readonly (readonly unknown[])[],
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
		for (const value of row) cost += cellCost(value) + 1;
		if (!ledger.take(cost)) return { rows: kept, truncatedBy: "bytes" };
		kept.push(encodeRow(row));
	}
	return { rows: kept, truncatedBy: capped ? "rows" : undefined };
};

/**
 * A cursor fetches `limit + 1` rows, so the row cap bites without materializing the result.
 * The SQL is interpolated because a cursor's query cannot be a bind parameter; it is the user's own SQL inside `begin read only`.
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
		const encoded = encodePage(page.rows, input.ledger, input.rowLimit);
		return {
			...locate(input.split, input.index),
			sql: input.split.sql,
			kind: "rows",
			columns,
			columnTypes: columnTypesOf(page),
			rows: encoded.rows,
			rowCount: encoded.rows.length,
			truncated: encoded.truncatedBy !== undefined,
			truncatedBy: encoded.truncatedBy,
			tookMs: elapsedSince(input.started),
		};
	} finally {
		// After a failed fetch the close fails too; the rollback is what releases the cursor.
		await input.statement(`close ${CURSOR}`, []).catch(() => undefined);
	}
};

/** Runs without a cursor, since `declare … cursor for explain` is not valid; a text-format plan returns as a rows page. */
const explainResult = async (input: {
	statement: SqlStatement;
	split: SplitStatement;
	index: number;
	ledger: ByteLedger;
	started: number;
}): Promise<StatementResult> => {
	const result = await input.statement(input.split.sql, []);
	const columns = columnsOf(result);
	const payload =
		result.rows.length === 1 && columns.length > 0
			? result.rows[0]?.[0]
			: undefined;
	const at = locate(input.split, input.index);
	// Priced before parsing so an oversized plan is never copied; a plan is one cell, so it is refused, not truncated.
	if (payload !== undefined && !input.ledger.take(cellCost(payload))) {
		throw new StudioDatabaseError(
			"query_failed",
			`the plan does not fit what is left of the run's ${QUERY_BYTES_MAX} byte budget.`,
			at,
		);
	}
	// Decoded rather than asserted, so `kind: "explain"` always holds a validated node array.
	let nodes: ExplainNode[];
	try {
		nodes = parseExplainJson(payload);
	} catch (cause) {
		// Only a payload proven not to be a plan becomes rows; other refusals, like a too-deep plan, are the statement's error.
		if (!(cause instanceof ExplainNotAPlanError)) throw cause;
		// Not capped at `rowLimit`: truncating would drop the `Planning Time:` and `Execution Time:` lines. The byte budget still applies.
		const encoded = encodePage(result.rows, input.ledger, result.rows.length);
		return {
			...at,
			sql: input.split.sql,
			kind: "rows",
			columns,
			columnTypes: columnTypesOf(result),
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
		columnTypes: [null],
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
			columnTypes: [],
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
 * Cancels from a second connection because the session's is busy; `pg_cancel_backend` keeps the pooled connection usable.
 * The second connection comes from the same pool, so it runs as the same role and needs no `pg_signal_backend` grant.
 */
const cancelBackend = async (
	executor: SqlExecutor,
	pid: number | null,
	live: () => boolean,
): Promise<void> => {
	if (pid === null) return;
	// Best effort: the run's error path answers the caller, and `statement_timeout` is the backstop.
	await executor
		.session(async (statement) => {
			// Checked with the connection in hand: if the run released `pid` while the pool was busy, cancelling it would
			// kill an unrelated app statement. Cancelling inside the run's own session would deadlock on an exhausted pool.
			if (!live()) return;
			await statement("select pg_cancel_backend($1)", [pid]);
		})
		.catch(() => undefined);
};

/** Cancel and timeout both arrive as SQLSTATE 57014, so the run's own signal decides; a tie reads as a cancel. */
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
	// Both budgets end as 57014; naming the run budget tells the reader `timeoutMs` is not the number to change.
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

const REFUSAL_POLICY =
	"the console runs reads and confirmed writes; everything else — DDL, transaction control, locking reads, SELECT … INTO — belongs outside it.";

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
 * Quotes a keyword only when the console does not run it: `explain update` quotes UPDATE, and
 * `select … for update` quotes nothing, since the offending part is a clause.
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

export const CONFIRMATION_TTL_MS = 300_000;

/** Caps a script previewing in a loop; eviction costs that script its oldest token, not a person mid-confirmation. */
export const CONFIRMATIONS_MAX = 256;

/** `sql` is the document's sha256, so the store never holds statement text yet binds to the exact text. */
export type ConfirmationEntry = {
	sql: string;
	schemaHash: string;
	expiresAt: number;
};

/** Issued-but-unconsumed confirmations, keyed by token. */
export type ConfirmationMap = Map<string, ConfirmationEntry>;

/** Binds a single-use token to the whole document's hash, so reordering cannot reuse it, and to the served schema hash; expired entries are swept only here. */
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
	// Evict the oldest token rather than refuse, since previewing several documents is legitimate.
	// Maps iterate in insertion order, so the first key is the oldest.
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

/** The entry dies on every outcome, so one yes never gets a second attempt; an unknown token or edited document is `mismatch`. */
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

/** `""` when there is no provider, and null when the lane has never served a schema, so a cold lane refuses writes. */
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

/** For callers with no lane; a lane passes its own map so tokens outlive one call. */
const fallbackConfirmations: ConfirmationMap = new Map();

/**
 * Reads share one read-only transaction per segment; each confirmed write autocommits alone, so a later failure leaves it applied.
 * Partial results ride the error ({@link StudioDatabaseError.statements}) because `queryResultSchema` has no error channel.
 */
export const runQuery = async (input: {
	executor: SqlExecutor;
	request: QueryRequest;
	signal: AbortSignal;
	/** Called synchronously once only `commit` is left, so `cancel` stops claiming a cancellation it cannot deliver. */
	onUncancellable?: () => void;
	/** The whole-run ceiling, clamped to the contract's. */
	runTimeoutMs?: number | undefined;
	/** Write confirmations bind to this hash, so a migration between preview and confirm is caught. */
	schemaHashProvider?: () => string;
	/** Lane-owned so tokens outlive one call; a module-local map stands in when absent. */
	confirmations?: ConfirmationMap;
	/** Refuses write documents before any handshake, since a read-only connector cannot run them. */
	readOnly?: boolean;
}): Promise<QueryResult> => {
	const statements = splitStatements(input.request.sql);
	if (statements.length > QUERY_STATEMENTS_MAX) {
		throw new StudioDatabaseError(
			"too_many_statements",
			`this run holds ${statements.length} statements; the console runs at most ${QUERY_STATEMENTS_MAX} at a time.`,
		);
	}

	// Classification shapes messages only; a write the classifier misses is refused by Postgres inside `begin read only` (SQLSTATE 25006).
	const classes = statements.map((split) => classifyStatement(split.sql));
	const writes = statements.flatMap((split, index) => {
		if (classes[index] !== "write") return [];
		const info = dmlInfo(split.sql);
		return info === null ? [] : [{ split, index, info }];
	});
	const refused = classes.indexOf("write");
	if (refused !== -1) {
		// Name the first statement the parser cannot name, not an earlier DML statement that would run.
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
			// An edited document or spent token gets a fresh preview, not a complaint about state the reader cannot see.
			throw requireConfirmation();
		}
	}

	const budget = Math.max(
		1,
		Math.floor(
			Math.min(
				input.request.timeoutMs ?? QUERY_TIMEOUT_MS_DEFAULT,
				QUERY_TIMEOUT_MS_MAX,
			),
		),
	);
	// Floored as well as capped, since the wire schema's check does not cover in-process callers.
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

	const cancelledBefore = (at: StatementLocation): StudioDatabaseError =>
		new StudioDatabaseError(
			"cancelled",
			`the run was cancelled before statement ${at.index + 1} of ${total}.`,
			at,
		);

	const budgetSpent = (at: StatementLocation): StudioDatabaseError =>
		new StudioDatabaseError(
			"timeout",
			`the run passed its ${runBudget} ms budget before statement ${at.index + 1} of ${total}; a console run holds one of the app's connections, so it is bounded whatever its statements ask for.`,
			at,
		);

	const writeInfo = new Map(writes.map(({ index, info }) => [index, info]));

	/** Results land in the shared array, so a run that dies mid-document still knows what finished. */
	const runReads = async (
		pending: Array<{ split: SplitStatement; index: number }>,
	): Promise<void> => {
		if (pending.length === 0) return;
		const own = await input.executor.session(async (statement) => {
			// Probe before `begin`: on a leaked app transaction, `begin read only` would join it and the run's commit or rollback would end the app's work.
			const probe = await statement(SESSION_PROBE, []);
			const fence = probeRow(probe);
			if (!isOwnSession(fence)) return false;
			const pid = backendPid(fence);
			await statement("begin read only", []);

			try {
				// `set local` reverts with the transaction, so the budget never leaks onto a pooled connection.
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
						// The run's ceiling becomes this statement's timeout, re-sent only when it changes.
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
					// Detach before commit: Postgres may commit before a cancel lands, and the pid is going back to the app.
					live = false;
					input.signal.removeEventListener("abort", onAbort);
				}

				const last = pending[pending.length - 1];
				// Last free cancel point, since rolling back a read-only transaction loses nothing; a later cancel on the final segment answers `cancelled: false`.
				if (last !== undefined && input.signal.aborted) {
					throw new StudioDatabaseError(
						"cancelled",
						`the run was cancelled after statement ${last.index + 1} of ${total}, before it committed.`,
						locate(last.split, last.index),
					);
				}
				// Only the document's last statement makes the run uncancellable; a later write can still be stopped before it starts.
				if (last !== undefined && last.index === total - 1) {
					input.onUncancellable?.();
				}
				await statement("commit", []);
				return true;
			} catch (cause) {
				await statement("rollback", []).catch(() => undefined);
				throw cause;
			} finally {
				// A read can set a session GUC (`select set_config('statement_timeout', '0', false)`) that survives the commit, so reset it.
				await statement("reset statement_timeout", []).catch(() => undefined);
			}
		});
		// Thrown outside the session, whose error path would roll back the app's inherited transaction.
		if (!own) throw inheritedTransaction();
	};

	/** Autocommits alone, so a mid-document failure leaves earlier writes applied and a cancel stops at a statement boundary. */
	const runWrite = async (
		split: SplitStatement,
		index: number,
		info: DmlInfo,
	): Promise<void> => {
		const at = locate(split, index);
		// Checked before the session opens, so a cancelled write never holds a pooled connection.
		if (input.signal.aborted) throw cancelledBefore(at);
		const left = Math.floor(deadline - performance.now());
		if (left <= 0) throw budgetSpent(at);
		const timeout = Math.min(budget, left);

		const own = await input.executor.session(async (statement) => {
			// Probe here too: a transaction the app left open would swallow the write.
			const probe = await statement(SESSION_PROBE, []);
			const fence = probeRow(probe);
			if (!isOwnSession(fence)) return false;
			const pid = backendPid(fence);

			let live = true;
			const onAbort = (): void => {
				void cancelBackend(input.executor, pid, () => live);
			};
			input.signal.addEventListener("abort", onAbort, { once: true });
			try {
				try {
					// No transaction, so no `set local`: the budget rides the session and `finally` resets it, since `SqlStatement` has no per-query timeout.
					await statement(`set statement_timeout = ${timeout}`, []);
					const started = performance.now();
					const result = await statement(split.sql, []);
					// The write committed when it answered, so it can no longer be cancelled.
					live = false;
					input.signal.removeEventListener("abort", onAbort);
					// The command tag's count, not the RETURNING rows; a driver with no tag reports zero rather than a guess.
					const tag = result.affectedCount;
					const applied = typeof tag === "number" ? tag : 0;
					const columns = columnsOf(result);
					const encoded = encodePage(result.rows, ledger, rowLimit);
					results.push({
						...at,
						sql: split.sql,
						kind: "write",
						write: { kind: info.kind, tables: info.tables, applied },
						columns,
						columnTypes: columnTypesOf(result),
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
				// The write already committed, so a document ending here drops its cancel entry before the reset.
				if (index === total - 1) input.onUncancellable?.();
			} finally {
				// Reset even on failure, so the budget never rides the connection back to the app's pool.
				await statement("reset statement_timeout", []).catch(() => undefined);
				input.signal.removeEventListener("abort", onAbort);
			}
			return true;
		});
		// Thrown outside the session so its error path does not roll back the app's transaction.
		if (!own) throw inheritedTransaction();
	};

	// A write flushes the pending reads first, so no read runs past the write's effects.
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
				// Unreachable past the handshake, but a map lookup is not a proof.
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
		// Carry finished results so the caller can show what did run.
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
