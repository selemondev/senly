// Driver failures are translated here so a Postgres stack never reaches the wire.
import type {
	DatabaseErrorCode,
	StatementLocation,
	StatementResult,
	WritePreview,
} from "./contract";

export class StudioDatabaseError extends Error {
	readonly code: DatabaseErrorCode;
	/** The console statement this failure belongs to, so the editor can underline it; lane reads leave it null. */
	readonly statement: StatementLocation | null;
	/** Set only on `confirmation_required`: the statements the issued token would run. */
	readonly preview: WritePreview | null;
	/** Results of a confirmed run that stopped partway, in document order. */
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
	// The instance cannot serve raw reads, which is not the caller's mistake.
	no_sql_access: 501,
	unsupported_dialect: 501,
	unknown_table: 400,
	unknown_column: 400,
	invalid_query: 400,
	timeout: 504,
	query_failed: 400,
	too_many_statements: 400,
	// 409, not 400: the document is valid and needs only a confirmed resubmission.
	confirmation_required: 409,
	confirmation_expired: 409,
	// The token's schema is gone; silently retrying against the new one is what this guard prevents.
	schema_drift: 409,
	// The connector serves reads only: permission, not conflict.
	read_only_connector: 403,
	// 403, not 400: the request is valid, but the console refuses statements that are not DML.
	write_statement: 403,
	// nginx's "client closed request": the caller chose this outcome, so it is not a server failure.
	cancelled: 499,
};

/** Postgres `query_canceled` — what a blown `statement_timeout` reports. */
const QUERY_CANCELED = "57014";

/** Maps a driver rejection to a lane error, reading SQLSTATE 57014 as the lane's timeout. */
export const toDatabaseError = (cause: unknown): StudioDatabaseError => {
	if (cause instanceof StudioDatabaseError) return cause;

	const sqlState =
		cause instanceof Object && "code" in cause && typeof cause.code === "string"
			? cause.code
			: null;
	if (sqlState === QUERY_CANCELED) {
		return new StudioDatabaseError(
			"timeout",
			"the database cancelled the statement: it ran past the lane's timeout. Narrow the filters or page with a smaller limit.",
		);
	}

	// First line only: the rest of a driver message carries hints, positions and stacks.
	const raw =
		cause instanceof Error ? cause.message : String(cause ?? "unknown error");
	return new StudioDatabaseError(
		"query_failed",
		raw.split("\n")[0]?.trim() ?? "unknown error",
	);
};
