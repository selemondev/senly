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

const isWordStart = (char: string): boolean =>
	(char >= "a" && char <= "z") ||
	(char >= "A" && char <= "Z") ||
	char === "_" ||
	char >= "\u0080";

const isDigit = (char: string): boolean => char >= "0" && char <= "9";

const isWordChar = (char: string): boolean =>
	isWordStart(char) || isDigit(char);

const isIdentifierChar = (char: string): boolean =>
	isWordChar(char) || char === "$";

const skipIdentifier = (sql: string, at: number): number => {
	let i = at + 1;
	while (i < sql.length && isIdentifierChar(sql[i] ?? "")) i++;
	return i;
};

const isEscapeString = (sql: string, at: number): boolean => {
	const prefix = sql[at - 1] ?? "";
	if (prefix !== "E" && prefix !== "e") return false;
	const before = sql[at - 2];
	return before === undefined || !isIdentifierChar(before);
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
	let i = at + 2;
	while (i < sql.length && sql[i] !== "\n" && sql[i] !== "\r") i++;
	return i;
};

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

const skipDollarQuoted = (sql: string, at: number): number => {
	if (isDigit(sql[at + 1] ?? "")) return -1;
	let i = at + 1;
	while (i < sql.length && isWordChar(sql[i] ?? "")) i++;
	if (sql[i] !== "$") return -1;
	const tag = sql.slice(at, i + 1);
	const close = sql.indexOf(tag, i + 1);
	return close === -1 ? sql.length : close + tag.length;
};

const skipOpaque = (sql: string, at: number): number => {
	const char = sql[at] ?? "";
	if (isWordChar(char)) return skipIdentifier(sql, at);
	if (char === "'") return skipQuoted(sql, at, "'", isEscapeString(sql, at));
	if (char === '"') return skipQuoted(sql, at, '"', false);
	if (char === "-" && sql[at + 1] === "-") return skipLineComment(sql, at);
	if (char === "/" && sql[at + 1] === "*") return skipBlockComment(sql, at);
	if (char === "$") return skipDollarQuoted(sql, at);
	return -1;
};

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

type Token = { text: string; start: number; end: number };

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
		const end = skipIdentifier(sql, i);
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

const EXPLAIN_WORDS = new Set(["ANALYZE", "ANALYSE", "VERBOSE"]);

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

const LOCKING_WORDS = new Set(["UPDATE", "SHARE", "NO", "KEY"]);

const CLASSIFY_MAX_DEPTH = 8;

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
	return classifyFrom(sql, cursor, depth + 1) === "write" ? "write" : "explain";
};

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

export const classifyStatement = (sql: string): StatementClass =>
	classifyFrom(sql, 0, 0);

export const leadingKeyword = (sql: string): string =>
	nextToken(sql, 0)?.text ?? "";

type DmlInfo = { kind: WriteKind; tables: string[] };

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

const insertInfo = (sql: string, at: number): DmlInfo | null => {
	const into = nextToken(sql, at);
	if (into === null || into.text !== "INTO") return null;
	const target = targetName(sql, into.end);
	return target === null ? null : { kind: "insert", tables: [target.name] };
};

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

export const dmlInfo = (sql: string): DmlInfo | null => dmlInfoFrom(sql, 0);

const CURSOR = '"senly_studio_cursor"';

const SESSION_PROBE = `select pg_backend_pid() as pid, ${OWN_TRANSACTION_COLUMN}`;

const backendPidSchema = z.object({ pid: z.number().int() });

const probeRow = (result: SqlStatementResult): Record<string, unknown> => {
	const row = result.rows[0] ?? [];
	return Object.fromEntries(
		result.fields.map((field, index) => [field.name, row[index]]),
	);
};

const backendPid = (row: Record<string, unknown>): number | null => {
	const parsed = backendPidSchema.safeParse(row);
	return parsed.success ? parsed.data.pid : null;
};

type ByteLedger = {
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

const TYPE_NAMES: Record<number, string> = {
	1082: "date",
	1114: "timestamp",
	1184: "timestamptz",
};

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
		let cost = 2;
		for (const value of row) cost += cellCost(value) + 1;
		if (!ledger.take(cost)) return { rows: kept, truncatedBy: "bytes" };
		kept.push(encodeRow(row));
	}
	return { rows: kept, truncatedBy: capped ? "rows" : undefined };
};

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
		await input.statement(`close ${CURSOR}`, []).catch(() => undefined);
	}
};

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
	if (payload !== undefined && !input.ledger.take(cellCost(payload))) {
		throw new StudioDatabaseError(
			"query_failed",
			`the plan does not fit what is left of the run's ${QUERY_BYTES_MAX} byte budget.`,
			at,
		);
	}
	let nodes: ExplainNode[];
	try {
		nodes = parseExplainJson(payload);
	} catch (cause) {
		if (!(cause instanceof ExplainNotAPlanError)) throw cause;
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

const cancelBackend = async (
	executor: SqlExecutor,
	pid: number | null,
	live: () => boolean,
): Promise<void> => {
	if (pid === null) return;
	await executor
		.session(async (statement) => {
			if (!live()) return;
			await statement("select pg_cancel_backend($1)", [pid]);
		})
		.catch(() => undefined);
};

const asRunError = (
	cause: unknown,
	at: StatementLocation,
	total: number,
	signal: AbortSignal,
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

export const CONFIRMATIONS_MAX = 256;

export type ConfirmationEntry = {
	sql: string;
	schemaHash: string;
	expiresAt: number;
};

export type ConfirmationMap = Map<string, ConfirmationEntry>;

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

const fallbackConfirmations: ConfirmationMap = new Map();

export const runQuery = async (input: {
	executor: SqlExecutor;
	request: QueryRequest;
	signal: AbortSignal;
	onUncancellable?: () => void;
	runTimeoutMs?: number | undefined;
	schemaHashProvider?: () => string;
	confirmations?: ConfirmationMap;
	readOnly?: boolean;
}): Promise<QueryResult> => {
	const statements = splitStatements(input.request.sql);
	if (statements.length > QUERY_STATEMENTS_MAX) {
		throw new StudioDatabaseError(
			"too_many_statements",
			`this run holds ${statements.length} statements; the console runs at most ${QUERY_STATEMENTS_MAX} at a time.`,
		);
	}

	const classes = statements.map((split) => classifyStatement(split.sql));
	const writes = statements.flatMap((split, index) => {
		if (classes[index] !== "write") return [];
		const info = dmlInfo(split.sql);
		return info === null ? [] : [{ split, index, info }];
	});
	const refused = classes.indexOf("write");
	if (refused !== -1) {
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

	const runReads = async (
		pending: Array<{ split: SplitStatement; index: number }>,
	): Promise<void> => {
		if (pending.length === 0) return;
		const own = await input.executor.session(async (statement) => {
			const probe = await statement(SESSION_PROBE, [], { simple: true });
			const fence = probeRow(probe);
			if (!isOwnSession(fence)) return false;
			const pid = backendPid(fence);

			try {
				await statement("set default_transaction_read_only = on", []);
				await statement("begin read only", []);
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
					live = false;
					input.signal.removeEventListener("abort", onAbort);
				}

				const last = pending[pending.length - 1];
				if (last !== undefined && input.signal.aborted) {
					throw new StudioDatabaseError(
						"cancelled",
						`the run was cancelled after statement ${last.index + 1} of ${total}, before it committed.`,
						locate(last.split, last.index),
					);
				}
				if (last !== undefined && last.index === total - 1) {
					input.onUncancellable?.();
				}
				await statement("commit", []);
				return true;
			} catch (cause) {
				await statement("rollback", []).catch(() => undefined);
				throw cause;
			} finally {
				await statement("reset statement_timeout", []).catch(() => undefined);
				await statement("reset default_transaction_read_only", []).catch(
					() => undefined,
				);
			}
		});
		if (!own) throw inheritedTransaction();
	};

	const runWrite = async (
		split: SplitStatement,
		index: number,
		info: DmlInfo,
	): Promise<void> => {
		const at = locate(split, index);
		if (input.signal.aborted) throw cancelledBefore(at);
		const left = Math.floor(deadline - performance.now());
		if (left <= 0) throw budgetSpent(at);
		const timeout = Math.min(budget, left);

		const own = await input.executor.session(async (statement) => {
			const probe = await statement(SESSION_PROBE, [], { simple: true });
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
					await statement(`set statement_timeout = ${timeout}`, []);
					const started = performance.now();
					const result = await statement(split.sql, []);
					live = false;
					input.signal.removeEventListener("abort", onAbort);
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
				if (index === total - 1) input.onUncancellable?.();
			} finally {
				await statement("reset statement_timeout", []).catch(() => undefined);
				input.signal.removeEventListener("abort", onAbort);
			}
			return true;
		});
		if (!own) throw inheritedTransaction();
	};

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
