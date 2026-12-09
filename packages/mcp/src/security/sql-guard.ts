import type { SecretRedactor } from "./secret-redactor";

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
	readonly leadingKeyword?: "SELECT" | "WITH" | "EXPLAIN" | "SHOW";
}

export interface ReadOnlySqlQueryResult {
	readonly sql: string;
	readonly rowCount: number;
	readonly truncated: boolean;
	readonly rows: ReadonlyArray<SqlRow>;
}

const ALLOWED_LEADING_KEYWORDS = new Set(["SELECT", "WITH", "EXPLAIN", "SHOW"]);

/**
 * Words that can change data or state from inside an accepted statement.
 * Statements that start with another keyword are refused anyway, and only
 * one statement is accepted, so this list covers what a SELECT, WITH,
 * EXPLAIN or SHOW can still carry.
 */
const FORBIDDEN_SQL_KEYWORDS = new Set([
	"INSERT",
	"UPDATE",
	"DELETE",
	"MERGE",
	"INTO",
	"CREATE",
	"DROP",
	"ALTER",
	"TRUNCATE",
	"GRANT",
	"REVOKE",
	"COPY",
	"CALL",
	"EXECUTE",
	"PREPARE",
	"DECLARE",
	"DO",
	"SET",
	"VACUUM",
	"LISTEN",
	"UNLISTEN",
	"NOTIFY",
	"LOCK",
]);

/** Functions that write, sleep, signal other sessions, read server files, or run SQL text. */
const FORBIDDEN_FUNCTION_NAMES = new Set([
	"set_config",
	"nextval",
	"setval",
	"pg_notify",
	"pg_reload_conf",
	"pg_rotate_logfile",
	"pg_promote",
	"pg_switch_wal",
	"pg_backup_start",
	"pg_backup_stop",
	"txid_current",
	"pg_current_xact_id",
	"pg_export_snapshot",
	"query_to_xml",
	"query_to_xml_and_xmlschema",
	"query_to_xmlschema",
	"cursor_to_xml",
	"cursor_to_xmlschema",
	"table_to_xml",
	"database_to_xml",
	"schema_to_xml",
	"current_setting",
]);

const FORBIDDEN_FUNCTION_PREFIXES = [
	"lo_",
	"dblink",
	"pg_advisory",
	"pg_try_advisory",
	"pg_read",
	"pg_ls_",
	"pg_stat_file",
	"pg_file",
	"pg_stat_reset",
	"pg_replication",
	"pg_create_",
	"pg_drop_",
	"pg_logical",
	"pg_import",
	"pg_terminate",
	"pg_cancel",
	"pg_sleep",
	"pg_wal_replay",
	"pg_log_",
];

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

const isForbiddenFunction = (name: string): boolean => {
	const lowered = name.toLowerCase();
	return (
		FORBIDDEN_FUNCTION_NAMES.has(lowered) ||
		FORBIDDEN_FUNCTION_PREFIXES.some((prefix) => lowered.startsWith(prefix))
	);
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
		const trimmedSql = rawSql.trim();
		const refuse = (reason: string): SqlValidationResult => ({
			allowed: false,
			normalizedSql: trimmedSql,
			reason,
		});

		if (trimmedSql.length === 0) {
			return refuse("SQL query must not be empty.");
		}
		if (trimmedSql.includes("\u0000")) {
			return refuse("SQL query must not contain NUL characters.");
		}

		const tokenized = tokenizePostgres(trimmedSql);
		if (!tokenized.ok) {
			return refuse(tokenized.reason);
		}

		const tokens = [...tokenized.tokens];
		while (tokens.length > 0) {
			const last = tokens.at(-1);
			if (last?.kind === "symbol" && last.text === ";") {
				tokens.pop();
			} else {
				break;
			}
		}

		if (tokens.some((token) => token.kind === "symbol" && token.text === ";")) {
			return refuse(
				"Multiple SQL statements separated by semicolons are not permitted.",
			);
		}

		const firstToken = tokens[0];
		const leadingKeyword =
			firstToken?.kind === "word" ? firstToken.text.toUpperCase() : undefined;
		if (
			leadingKeyword === undefined ||
			!ALLOWED_LEADING_KEYWORDS.has(leadingKeyword)
		) {
			return refuse(
				`Only read-only SELECT, WITH, EXPLAIN, or SHOW queries are permitted (received '${leadingKeyword ?? "unknown"}').`,
			);
		}

		for (let position = 0; position < tokens.length; position += 1) {
			const token = tokens[position];
			if (token === undefined) {
				continue;
			}
			if (
				token.kind === "word" &&
				FORBIDDEN_SQL_KEYWORDS.has(token.text.toUpperCase())
			) {
				return refuse(
					`Forbidden SQL keyword '${token.text.toUpperCase()}' detected. Read-only queries only.`,
				);
			}
			const following = tokens[position + 1];
			const callsFunction =
				following?.kind === "symbol" && following.text === "(";
			if (
				callsFunction &&
				(token.kind === "word" || token.kind === "quoted-identifier") &&
				isForbiddenFunction(token.text)
			) {
				return refuse(
					`Function '${token.text.toLowerCase()}' is not permitted: it can write, wait, signal other sessions, read server files, or run SQL text.`,
				);
			}
		}

		const statementEnd = trimmedSql.replace(/;[\s;]*$/, "");
		return {
			allowed: true,
			normalizedSql: statementEnd,
			reason: "Read-only SQL statement validated.",
			// SAFETY: ALLOWED_LEADING_KEYWORDS holds exactly these four keywords, checked above.
			leadingKeyword: leadingKeyword as "SELECT" | "WITH" | "EXPLAIN" | "SHOW",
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

		// Row-producing statements get the limit inside SQL, so the database
		// never sends more than one row past it. The newlines end any trailing
		// line comment before the closing parenthesis.
		const boundedSql =
			validation.leadingKeyword === "SELECT" ||
			validation.leadingKeyword === "WITH"
				? `SELECT * FROM (\n${validation.normalizedSql}\n) AS senly_mcp_rows LIMIT ${effectiveLimit + 1}`
				: validation.normalizedSql;

		const rawRows = await executor(boundedSql, {
			maxRows: effectiveLimit + 1,
			statementTimeoutMs: this.statementTimeoutMs,
		});
		const truncated = rawRows.length > effectiveLimit;
		const slicedRows = truncated ? rawRows.slice(0, effectiveLimit) : rawRows;

		const redactedRows = slicedRows.map((row) =>
			this.redactor.redactValue(row),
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
	query(
		text: string,
		values?: readonly unknown[],
	): Promise<PostgresQueryResultLike>;
	release(): void;
}

export interface PostgresPoolLike {
	connect(): Promise<PostgresClientLike>;
}

/**
 * Builds a `SqlQueryExecutor` for a node-postgres `Pool`. Each query runs in
 * its own `READ ONLY` transaction with a local statement timeout and is
 * always rolled back. It passes an empty values array, which makes
 * node-postgres use the extended protocol, and that protocol refuses more
 * than one statement. Use it with a database role that can only read.
 */
export const createPostgresReadOnlyExecutor =
	(pool: PostgresPoolLike): SqlQueryExecutor =>
	async (sqlQuery, options) => {
		const client = await pool.connect();
		try {
			await client.query("BEGIN TRANSACTION READ ONLY");
			const timeout = Math.max(1, Math.trunc(options.statementTimeoutMs));
			await client.query(`SET LOCAL statement_timeout = ${timeout}`);
			await client.query("SET LOCAL standard_conforming_strings = on");
			const result = await client.query(sqlQuery, []);
			return result.rows.slice(0, options.maxRows);
		} finally {
			await client.query("ROLLBACK").catch(() => undefined);
			client.release();
		}
	};
