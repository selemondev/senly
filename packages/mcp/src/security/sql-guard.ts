import type { SecretRedactor } from "./secret-redactor";
import { checkReportRole, compileReport, reportRow } from "./sql-reports";

export type SqlColumnValue =
	| string
	| number
	| boolean
	| bigint
	| null
	| undefined
	| Date
	| Uint8Array
	| readonly SqlColumnValue[]
	| { readonly [key: string]: SqlColumnValue };

export type SqlRow = Readonly<Record<string, SqlColumnValue>>;

export interface SqlExecutionOptions {
	/** The executor must not return more rows than this. */
	readonly maxRows: number;
	/** The executor must stop the statement after this many milliseconds. */
	readonly statementTimeoutMs: number;
}

/**
 * Runs one statement that `ReadOnlySqlGuard` accepted. A safe executor runs
 * it inside a READ ONLY transaction, through a protocol that refuses more
 * than one statement, with a statement timeout, and rolls back afterwards.
 * `createPostgresReadOnlyExecutor` builds one for node-postgres.
 */
export type SqlQueryExecutor = (
	sqlQuery: string,
	options: SqlExecutionOptions,
) => Promise<ReadonlyArray<SqlRow>>;

export interface SqlValidationResult {
	readonly allowed: boolean;
	readonly normalizedSql: string;
	readonly reason: string;
	/** The leading keyword of an accepted statement. */
	readonly leadingKeyword?: "SELECT";
}

export interface ReadOnlySqlQueryResult {
	readonly sql: string;
	readonly rowCount: number;
	readonly truncated: boolean;
	readonly rows: ReadonlyArray<SqlRow>;
}

const DEFAULT_ROW_LIMIT = 100;
const MAXIMUM_ROW_LIMIT = 500;
const DEFAULT_STATEMENT_TIMEOUT_MS = 5_000;

type SqlToken =
	| { readonly kind: "word"; readonly text: string }
	| { readonly kind: "quoted-identifier"; readonly text: string }
	| { readonly kind: "literal" }
	| { readonly kind: "symbol"; readonly text: string };

type TokenizeResult =
	| { readonly ok: true; readonly tokens: readonly SqlToken[] }
	| { readonly ok: false; readonly reason: string };

const isWordStart = (character: string): boolean =>
	/[A-Za-z_\u0080-\uffff]/.test(character);
const isWordPart = (character: string): boolean =>
	/[A-Za-z0-9_$\u0080-\uffff]/.test(character);

/**
 * Splits PostgreSQL text into words, quoted identifiers, literals and
 * symbols. It follows PostgreSQL's quoting rules, so text inside a string,
 * a dollar-quoted body, an escape string or a comment never counts as SQL:
 * - `'...'` with `''` inside, and `E'...'` with backslash escapes
 * - `$tag$...$tag$` dollar quoting
 * - `"..."` identifiers with `""` inside
 * - `-- ...` line comments and nested `/* ... *\/` block comments
 * Anything left open is refused.
 */
export const tokenizePostgres = (sql: string): TokenizeResult => {
	const tokens: SqlToken[] = [];
	let index = 0;
	const length = sql.length;

	while (index < length) {
		const character = sql[index] ?? "";
		const next = sql[index + 1] ?? "";

		if (/\s/.test(character)) {
			index += 1;
			continue;
		}

		if (character === "-" && next === "-") {
			index += 2;
			while (index < length && sql[index] !== "\n") {
				index += 1;
			}
			continue;
		}

		if (character === "/" && next === "*") {
			let depth = 1;
			index += 2;
			while (index < length && depth > 0) {
				if (sql[index] === "/" && sql[index + 1] === "*") {
					depth += 1;
					index += 2;
				} else if (sql[index] === "*" && sql[index + 1] === "/") {
					depth -= 1;
					index += 2;
				} else {
					index += 1;
				}
			}
			if (depth > 0) {
				return {
					ok: false,
					reason: "SQL query has an unterminated block comment.",
				};
			}
			continue;
		}

		const escapeString =
			(character === "E" || character === "e") &&
			next === "'" &&
			(index === 0 || !isWordPart(sql[index - 1] ?? ""));
		if (character === "'" || escapeString) {
			index += escapeString ? 2 : 1;
			let closed = false;
			while (index < length) {
				const current = sql[index];
				if (escapeString && current === "\\") {
					index += 2;
					continue;
				}
				if (current === "'" && sql[index + 1] === "'") {
					index += 2;
					continue;
				}
				if (current === "'") {
					index += 1;
					closed = true;
					break;
				}
				index += 1;
			}
			if (!closed) {
				return {
					ok: false,
					reason: "SQL query has an unterminated string literal.",
				};
			}
			tokens.push({ kind: "literal" });
			continue;
		}

		if (character === "$") {
			const tagMatch = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(index));
			if (tagMatch !== null) {
				const tag = tagMatch[0];
				const bodyStart = index + tag.length;
				const closing = sql.indexOf(tag, bodyStart);
				if (closing === -1) {
					return {
						ok: false,
						reason: "SQL query has an unterminated dollar-quoted string.",
					};
				}
				index = closing + tag.length;
				tokens.push({ kind: "literal" });
				continue;
			}
			if (/[0-9]/.test(next)) {
				return { ok: false, reason: "SQL query must not use bind parameters." };
			}
		}

		if (character === '"') {
			index += 1;
			let text = "";
			let closed = false;
			while (index < length) {
				if (sql[index] === '"' && sql[index + 1] === '"') {
					text += '"';
					index += 2;
					continue;
				}
				if (sql[index] === '"') {
					index += 1;
					closed = true;
					break;
				}
				text += sql[index];
				index += 1;
			}
			if (!closed) {
				return {
					ok: false,
					reason: "SQL query has an unterminated quoted identifier.",
				};
			}
			tokens.push({ kind: "quoted-identifier", text });
			continue;
		}

		if (isWordStart(character)) {
			let end = index + 1;
			while (end < length && isWordPart(sql[end] ?? "")) {
				end += 1;
			}
			tokens.push({ kind: "word", text: sql.slice(index, end) });
			index = end;
			continue;
		}

		if (/[0-9]/.test(character) || (character === "." && /[0-9]/.test(next))) {
			let end = index + 1;
			while (end < length && /[0-9A-Za-z_.]/.test(sql[end] ?? "")) {
				end += 1;
			}
			tokens.push({ kind: "literal" });
			index = end;
			continue;
		}

		tokens.push({ kind: "symbol", text: character });
		index += 1;
	}

	return { ok: true, tokens };
};

export class ReadOnlySqlGuard {
	private readonly redactor: SecretRedactor;
	private readonly defaultRowLimit: number;
	private readonly maximumRowLimit: number;
	private readonly statementTimeoutMs: number;

	public constructor(options: {
		readonly redactor: SecretRedactor;
		readonly defaultRowLimit?: number;
		readonly maximumRowLimit?: number;
		readonly statementTimeoutMs?: number;
	}) {
		this.redactor = options.redactor;
		this.defaultRowLimit = options.defaultRowLimit ?? DEFAULT_ROW_LIMIT;
		this.maximumRowLimit = options.maximumRowLimit ?? MAXIMUM_ROW_LIMIT;
		this.statementTimeoutMs =
			options.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS;
	}

	public validate(rawSql: string): SqlValidationResult {
		const normalizedSql = compileReport(rawSql);
		if (!normalizedSql)
			return {
				allowed: false,
				normalizedSql: "",
				reason:
					"Select day, currency, status or records from senly_mcp.payment_counts or senly_mcp.invoice_counts.",
			};
		return {
			allowed: true,
			normalizedSql,
			reason: "Scoped billing report.",
			leadingKeyword: "SELECT",
		};
	}

	public async execute(
		executor: SqlQueryExecutor,
		rawSql: string,
		requestedMaxRows?: number,
	): Promise<ReadOnlySqlQueryResult> {
		const validation = this.validate(rawSql);
		if (!validation.allowed) {
			throw new Error(validation.reason);
		}

		const effectiveLimit = Math.min(
			Math.max(
				1,
				requestedMaxRows !== undefined && Number.isInteger(requestedMaxRows)
					? requestedMaxRows
					: this.defaultRowLimit,
			),
			this.maximumRowLimit,
		);

		const boundedSql = compileReport(
			validation.normalizedSql,
			effectiveLimit + 1,
		);
		if (!boundedSql) throw new Error("Invalid report.");
		const rawRows = await executor(boundedSql, {
			maxRows: effectiveLimit + 1,
			statementTimeoutMs: this.statementTimeoutMs,
		});
		const truncated = rawRows.length > effectiveLimit;
		const slicedRows = truncated ? rawRows.slice(0, effectiveLimit) : rawRows;

		const redactedRows = slicedRows.map((row) =>
			this.redactor.redactValue(reportRow.parse(row)),
		);

		return {
			sql: validation.normalizedSql,
			rowCount: redactedRows.length,
			truncated,
			rows: redactedRows,
		};
	}
}

export interface PostgresQueryResultLike {
	readonly rows: Awaited<ReturnType<SqlQueryExecutor>>;
}

export interface PostgresClientLike {
	query(text: string, values?: unknown[]): Promise<PostgresQueryResultLike>;
	release(destroy?: boolean): void;
}

export interface PostgresPoolLike {
	connect(): Promise<PostgresClientLike>;
}

/** Runs a report in a dedicated read-only transaction. A nonempty bind
 * list forces node-postgres to use the extended protocol. */
export const createPostgresReadOnlyExecutor =
	(pool: PostgresPoolLike): SqlQueryExecutor =>
	async (sqlQuery, options) => {
		const sql = compileReport(sqlQuery);
		if (!sql) throw new Error("Invalid report.");
		const timeout = options.statementTimeoutMs;
		if (
			!Number.isSafeInteger(timeout) ||
			timeout < 1 ||
			timeout > DEFAULT_STATEMENT_TIMEOUT_MS ||
			!Number.isSafeInteger(options.maxRows) ||
			options.maxRows < 1 ||
			options.maxRows > MAXIMUM_ROW_LIMIT + 1
		)
			throw new Error("Invalid report limits.");
		const client = await pool.connect();
		try {
			await client.query("BEGIN TRANSACTION READ ONLY");
			await client.query("SET LOCAL search_path = pg_catalog");
			await client.query(`SET LOCAL statement_timeout = ${timeout}`);
			const permissions = await client.query(checkReportRole);
			if (permissions.rows[0]?.scoped !== true)
				throw new Error("MCP requires a dedicated reporting role.");
			const result = await client.query(
				`SELECT * FROM (${sql}) AS senly_mcp_rows LIMIT $1`,
				[options.maxRows],
			);
			return result.rows.slice(0, options.maxRows);
		} finally {
			let destroy = false;
			try {
				await client.query("ROLLBACK");
			} catch {
				destroy = true;
			}
			client.release(destroy);
		}
	};
