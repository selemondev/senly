/**
 * The SQL console's statement layer: what one document splits into, and what
 * each statement is.
 *
 * The splitter is a postgres-only reduction of data-peek's dialect-aware
 * splitter (apps/desktop/src/main/lib/sql-parser.ts, MIT, Copyright (c) 2024
 * Rohith Gilla) with its line-range walk (lib/parse-statements.ts) folded in:
 * the same literal, comment and dollar-quote skipping, without the MySQL
 * backtick, `[bracket]`, `#`-comment and routine-`BEGIN…END` branches this lane
 * cannot meet, and with line numbers tracked during the single pass instead of
 * by re-finding each statement in the source.
 *
 * `classifyStatement` is a MESSAGE-QUALITY device, not a security boundary. The
 * boundary is postgres': every console run happens inside `begin read only`, so
 * a write the classifier misses is refused by the server with SQLSTATE 25006
 * and rolled back. What the classifier buys is a refusal that names the
 * statement, its keyword and its lines before anything is sent.
 */
import type { StatementKind } from "./contract";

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
