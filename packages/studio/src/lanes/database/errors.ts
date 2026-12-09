import * as z from "zod";

import type {
	DatabaseErrorCode,
	StatementLocation,
	StatementResult,
	WritePreview,
} from "./contract";

export class StudioDatabaseError extends Error {
	readonly code: DatabaseErrorCode;
	readonly statement: StatementLocation | null;
	readonly preview: WritePreview | null;
	readonly statements?: StatementResult[];

	constructor(
		code: DatabaseErrorCode,
		message: string,
		statement: StatementLocation | null = null,
		preview: WritePreview | null = null,
		statements?: StatementResult[],
	) {
		super(message);
		this.name = "StudioDatabaseError";
		this.code = code;
		this.statement = statement;
		this.preview = preview;
		this.statements = statements;
	}
}

export const DATABASE_ERROR_STATUS: Record<DatabaseErrorCode, number> = {
	no_sql_access: 501,
	unsupported_dialect: 501,
	console_unavailable: 501,
	unknown_table: 400,
	unknown_column: 400,
	invalid_query: 400,
	timeout: 504,
	query_failed: 400,
	too_many_statements: 400,
	confirmation_required: 409,
	confirmation_expired: 409,
	schema_drift: 409,
	read_only_connector: 403,
	write_statement: 403,
	cancelled: 499,
};

const QUERY_CANCELED = "57014";

const MYSQL_TIMEOUT_CODES: ReadonlySet<string> = new Set([
	"ER_QUERY_TIMEOUT",
	"ER_QUERY_INTERRUPTED",
]);

const sqlStateSchema = z.object({ code: z.string() });

export const sqlStateOf = (cause: unknown): string | null => {
	const parsed = sqlStateSchema.safeParse(cause);
	return parsed.success ? parsed.data.code : null;
};

export const toDatabaseError = (cause: unknown): StudioDatabaseError => {
	if (cause instanceof StudioDatabaseError) return cause;

	const sqlState = sqlStateOf(cause);
	if (
		sqlState === QUERY_CANCELED ||
		(sqlState !== null && MYSQL_TIMEOUT_CODES.has(sqlState))
	) {
		return new StudioDatabaseError(
			"timeout",
			"the database cancelled the statement: it ran past the lane's timeout. Narrow the filters or page with a smaller limit.",
		);
	}

	const raw =
		cause instanceof Error ? cause.message : String(cause ?? "unknown error");
	return new StudioDatabaseError(
		"query_failed",
		raw.split("\n")[0]?.trim() ?? "unknown error",
	);
};
