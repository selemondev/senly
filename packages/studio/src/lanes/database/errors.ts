/**
 * The lane's one error type. Every failure the UI can act on carries a stable
 * {@link DatabaseErrorCode}; driver failures are translated here so a postgres
 * stack never reaches the wire.
 */
import type {
	DatabaseErrorCode,
	StatementLocation,
	StatementResult,
	WritePreview,
} from "./contract";

export class StudioDatabaseError extends Error {
	readonly code: DatabaseErrorCode;
	/**
	 * Which statement of a console run this failure belongs to, when it belongs
	 * to one. The wire carries it so the editor can underline the statement
	 * instead of the whole document; a lane read never sets it.
	 */
	readonly statement: StatementLocation | null;
	/**
	 * The preview a `confirmation_required` refusal carries, and no other
	 * code does: the statements the token it issues would run, so the
	 * caller can confirm what they wrote rather than a code that says
	 * "confirm" and shows nothing.
	 */
	readonly preview: WritePreview | null;
	/**
	 * The results a run that died mid-document leaves behind: every
	 * statement that had already answered, reads and writes alike, in
	 * document order. Set only by a confirmed run that stopped partway —
	 * a refusal before any execution carries nothing.
	 */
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
	too_many_statements: 400,
	// Conflict, not bad request: the document is exactly what the lane read,
	// and its write is one confirmed resubmission away. The expiry-family
	// codes share it — the answer is state, not a mistake.
	confirmation_required: 409,
	confirmation_expired: 409,
	// The schema the token was issued against is gone; retrying against the
	// moved one silently is the failure mode the guard exists to prevent.
	schema_drift: 409,
	// The connector serves reads only: permission, not conflict.
	read_only_connector: 403,
	// Not 400: the request is well-formed and the lane understood it exactly.
	// It is refused because the statement is not DML — a database's shape is
	// not a console decision.
	write_statement: 403,
	// nginx's "client closed request". The caller asked for this outcome, so it
	// is reported rather than dressed up as a server failure.
	cancelled: 499,
};

/** Postgres `query_canceled` — what a blown `statement_timeout` reports. */
const QUERY_CANCELED = "57014";

/**
 * Translate a driver rejection into a lane error. A cancelled statement is the
 * lane's own timeout firing; everything else is a rejected query.
 */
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

	// First line only: driver messages carry hints, positions and stacks after
	// it, and none of that belongs on the wire.
	const raw =
		cause instanceof Error ? cause.message : String(cause ?? "unknown error");
	return new StudioDatabaseError(
		"query_failed",
		raw.split("\n")[0]?.trim() ?? "unknown error",
	);
};
