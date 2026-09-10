/**
 * The lane's one error type. Every failure the UI can act on carries a stable
 * {@link DatabaseErrorCode}; driver failures are translated here so a postgres
 * stack never reaches the wire.
 */
import type { DatabaseErrorCode } from "./contract";

export class StudioDatabaseError extends Error {
	readonly code: DatabaseErrorCode;

	constructor(code: DatabaseErrorCode, message: string) {
		super(message);
		this.name = "StudioDatabaseError";
		this.code = code;
	}
}

/** HTTP status per lane error code. */
export const DATABASE_ERROR_STATUS: Record<DatabaseErrorCode, number> = {
	// The instance simply cannot serve raw reads: not the caller's mistake.
	no_sql_access: 501,
	unsupported_dialect: 501,
	unknown_table: 400,
	unknown_column: 400,
	invalid_query: 400,
	timeout: 504,
	query_failed: 400,
};

/** Postgres `query_canceled` — what a blown `statement_timeout` reports. */
const QUERY_CANCELED = "57014";

/**
 * Translate a driver rejection into a lane error. A cancelled statement is the
 * lane's own timeout firing; everything else is a rejected query.
 */
export const toDatabaseError = (error: unknown): StudioDatabaseError => {
	if (error instanceof StudioDatabaseError) return error;

	const sqlState =
		error instanceof Object && "code" in error && typeof error.code === "string"
			? error.code
			: null;
	if (sqlState === QUERY_CANCELED) {
		return new StudioDatabaseError(
			"timeout",
			"the database cancelled the statement: it ran past the lane's timeout. Narrow the filters or page with a smaller limit.",
		);
	}

	// First line only: driver messages carry hints, positions and stacks after
	// it, and none of that belongs on the wire.
	const raw =
		error instanceof Error ? error.message : String(error ?? "unknown error");
	return new StudioDatabaseError(
		"query_failed",
		raw.split("\n")[0]?.trim() ?? "unknown error",
	);
};
