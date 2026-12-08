import type { SecretRedactor } from "./secret-redactor";

export type SqlQueryExecutor = (
	sqlQuery: string,
	parameters?: readonly unknown[],
) => Promise<ReadonlyArray<Readonly<Record<string, unknown>>>>;

export interface SqlValidationResult {
	readonly allowed: boolean;
	readonly normalizedSql: string;
	readonly reason: string;
}

export interface ReadOnlySqlQueryResult {
	readonly sql: string;
	readonly rowCount: number;
	readonly truncated: boolean;
	readonly rows: ReadonlyArray<Readonly<Record<string, unknown>>>;
}

const ALLOWED_LEADING_KEYWORDS = new Set(["SELECT", "WITH", "EXPLAIN", "SHOW"]);

const FORBIDDEN_SQL_KEYWORDS = new Set([
	"INSERT",
	"UPDATE",
	"DELETE",
	"DROP",
	"ALTER",
	"TRUNCATE",
	"CREATE",
	"REPLACE",
	"MERGE",
	"GRANT",
	"REVOKE",
	"COPY",
	"CALL",
	"EXECUTE",
	"DO",
	"SET",
	"VACUUM",
	"ATTACH",
	"DETACH",
	"PRAGMA",
	"LOCK",
	"COMMIT",
	"ROLLBACK",
	"SAVEPOINT",
]);

const DEFAULT_ROW_LIMIT = 100;
const MAXIMUM_ROW_LIMIT = 500;

/**
 * Strips SQL comments and string literals so keyword inspection cannot be
 * fooled by quoted identifiers/strings or comment-hidden statements.
 */
const stripCommentsAndStringLiterals = (rawSql: string): string => {
	let output = "";
	let index = 0;

	while (index < rawSql.length) {
		const currentChar = rawSql[index];
		const nextChar = rawSql[index + 1];

		if (currentChar === "-" && nextChar === "-") {
			index += 2;
			while (index < rawSql.length && rawSql[index] !== "\n") {
				index += 1;
			}
			output += " ";
			continue;
		}

		if (currentChar === "/" && nextChar === "*") {
			index += 2;
			while (
				index < rawSql.length &&
				!(rawSql[index] === "*" && rawSql[index + 1] === "/")
			) {
				index += 1;
			}
			index += 2;
			output += " ";
			continue;
		}

		if (currentChar === "'") {
			index += 1;
			while (index < rawSql.length) {
				if (rawSql[index] === "'" && rawSql[index + 1] === "'") {
					index += 2;
					continue;
				}
				if (rawSql[index] === "'") {
					index += 1;
					break;
				}
				index += 1;
			}
			output += " '' ";
			continue;
		}

		output += currentChar;
		index += 1;
	}

	return output;
};

export class ReadOnlySqlGuard {
	private readonly redactor: SecretRedactor;
	private readonly defaultRowLimit: number;
	private readonly maximumRowLimit: number;

	public constructor(options: {
		readonly redactor: SecretRedactor;
		readonly defaultRowLimit?: number;
		readonly maximumRowLimit?: number;
	}) {
		this.redactor = options.redactor;
		this.defaultRowLimit = options.defaultRowLimit ?? DEFAULT_ROW_LIMIT;
		this.maximumRowLimit = options.maximumRowLimit ?? MAXIMUM_ROW_LIMIT;
	}

	public validate(rawSql: string): SqlValidationResult {
		const trimmedSql = rawSql.trim();
		if (trimmedSql.length === 0) {
			return {
				allowed: false,
				normalizedSql: "",
				reason: "SQL query must not be empty.",
			};
		}

		const sanitizedForInspection = stripCommentsAndStringLiterals(trimmedSql);
		const withoutTrailingSemicolon = sanitizedForInspection
			.trim()
			.replace(/;+\s*$/, "");

		if (withoutTrailingSemicolon.includes(";")) {
			return {
				allowed: false,
				normalizedSql: trimmedSql,
				reason:
					"Multiple SQL statements separated by semicolons are not permitted.",
			};
		}

		const keywordTokens = withoutTrailingSemicolon
			.toUpperCase()
			.match(/[A-Z_][A-Z0-9_]*/g);

		if (keywordTokens === null || keywordTokens.length === 0) {
			return {
				allowed: false,
				normalizedSql: trimmedSql,
				reason: "SQL query does not contain a recognizable statement.",
			};
		}

		const leadingKeyword = keywordTokens[0];
		if (
			leadingKeyword === undefined ||
			!ALLOWED_LEADING_KEYWORDS.has(leadingKeyword)
		) {
			return {
				allowed: false,
				normalizedSql: trimmedSql,
				reason: `Only read-only SELECT, WITH, EXPLAIN, or SHOW queries are permitted (received '${leadingKeyword ?? "unknown"}').`,
			};
		}

		for (const token of keywordTokens) {
			if (FORBIDDEN_SQL_KEYWORDS.has(token)) {
				return {
					allowed: false,
					normalizedSql: trimmedSql,
					reason: `Forbidden SQL keyword '${token}' detected. Read-only queries only.`,
				};
			}
		}

		if (/\bINTO\s+OUTFILE\b/i.test(withoutTrailingSemicolon)) {
			return {
				allowed: false,
				normalizedSql: trimmedSql,
				reason: "SELECT INTO OUTFILE is not permitted.",
			};
		}

		return {
			allowed: true,
			normalizedSql: trimmedSql.replace(/;+\s*$/, ""),
			reason: "Read-only SQL statement validated.",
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
				Number.isInteger(requestedMaxRows)
					? (requestedMaxRows as number)
					: this.defaultRowLimit,
			),
			this.maximumRowLimit,
		);

		const rawRows = await executor(validation.normalizedSql);
		const truncated = rawRows.length > effectiveLimit;
		const slicedRows = truncated ? rawRows.slice(0, effectiveLimit) : rawRows;

		const redactedRows = slicedRows.map(
			(row) =>
				this.redactor.redactValue(row) as Readonly<Record<string, unknown>>,
		);

		return {
			sql: validation.normalizedSql,
			rowCount: redactedRows.length,
			truncated,
			rows: redactedRows,
		};
	}
}
