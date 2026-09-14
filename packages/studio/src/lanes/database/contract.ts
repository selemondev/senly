/**
 * Wire contract for the database lane (Layer B): schema introspection and
 * read-only row reads. Imported by BOTH the connector routes and the UI, so
 * this module must stay free of node/browser APIs — types and zod schemas
 * only.
 *
 * Cells cross the wire as JSON-safe values: timestamps as ISO strings, bigint
 * and numeric as decimal strings (precision survives, JS numbers would not),
 * bytea as base64 with a byte length, json/jsonb parsed through. The column's
 * `dataType` tells the UI how to render, so the encoding stays boring.
 */
import * as z from "zod";

export const DATABASE_LANE_BASE = "/api/studio/database";

/** Postgres only for now: `KyselyDatabaseType` has a single member today. */
export const databaseDialectSchema = z.enum(["postgres"]);
export type DatabaseDialect = z.infer<typeof databaseDialectSchema>;

export const columnMetaSchema = z.object({
	name: z.string(),
	/** Physical type as the database reports it, e.g. `character varying`. */
	dataType: z.string(),
	nullable: z.boolean(),
	isPrimaryKey: z.boolean(),
	isUnique: z.boolean(),
	hasDefault: z.boolean(),
	defaultExpression: z.string().nullable(),
	isGenerated: z.boolean(),
	/** Present for enum-typed columns. */
	enumValues: z.array(z.string()).nullable(),
	maxLength: z.number().int().nullable(),
	ordinal: z.number().int(),
});
export type ColumnMeta = z.infer<typeof columnMetaSchema>;

export const foreignKeyMetaSchema = z.object({
	name: z.string(),
	columns: z.array(z.string()),
	referencedTable: z.string(),
	referencedColumns: z.array(z.string()),
	onDelete: z.string().nullable(),
	onUpdate: z.string().nullable(),
});
export type ForeignKeyMeta = z.infer<typeof foreignKeyMetaSchema>;

export const indexMetaSchema = z.object({
	name: z.string(),
	columns: z.array(z.string()),
	unique: z.boolean(),
});
export type IndexMeta = z.infer<typeof indexMetaSchema>;

export const tableMetaSchema = z.object({
	schema: z.string(),
	name: z.string(),
	columns: z.array(columnMetaSchema),
	primaryKey: z.array(z.string()),
	foreignKeys: z.array(foreignKeyMetaSchema),
	indexes: z.array(indexMetaSchema),
	/** Planner estimate — cheap. Exact counts come from the count endpoint. */
	approximateRowCount: z.number().int().nullable(),
	/**
	 * True when the table is declared by the instance's compiled schema
	 * (`senly.$schema`), false for tables the host app owns.
	 */
	senlyOwned: z.boolean(),
});
export type TableMeta = z.infer<typeof tableMetaSchema>;

export const schemaSnapshotSchema = z.object({
	dialect: databaseDialectSchema,
	tables: z.array(tableMetaSchema),
	capturedAt: z.string(),
	/** Server-side read-only lane state, mirrored from the connector flags. */
	readOnly: z.boolean(),
	/**
	 * md5 over the snapshot's schema content (`dialect` and `tables`), as the
	 * lane computes it. The anchor of the write-confirmation handshake: a
	 * token issued under one hash is refused once the hash the connector
	 * serves has moved, so a console holding a stale schema cannot confirm a
	 * write against a schema that changed under it.
	 */
	schemaHash: z.string().length(32),
});
export type SchemaSnapshot = z.infer<typeof schemaSnapshotSchema>;

export const filterOperatorSchema = z.enum([
	"eq",
	"ne",
	"contains",
	"starts_with",
	"gt",
	"gte",
	"lt",
	"lte",
	"is_null",
	"is_not_null",
]);
export type FilterOperator = z.infer<typeof filterOperatorSchema>;

/** Operators that ignore any supplied value. */
export const UNARY_OPERATORS: FilterOperator[] = ["is_null", "is_not_null"];

export const rowFilterSchema = z.object({
	column: z.string(),
	operator: filterOperatorSchema,
	value: z.string().optional(),
});
export type RowFilter = z.infer<typeof rowFilterSchema>;

export const sortDirectionSchema = z.enum(["asc", "desc"]);
export type SortDirection = z.infer<typeof sortDirectionSchema>;

export const ROWS_LIMIT_DEFAULT = 50;
export const ROWS_LIMIT_MAX = 200;

export const rowsQuerySchema = z.object({
	table: z.string(),
	schema: z.string().default("public"),
	limit: z
		.number()
		.int()
		.min(1)
		.max(ROWS_LIMIT_MAX)
		.default(ROWS_LIMIT_DEFAULT),
	offset: z.number().int().min(0).default(0),
	sort: z
		.object({ column: z.string(), direction: sortDirectionSchema })
		.optional(),
	filters: z.array(rowFilterSchema).default([]),
});
export type RowsQuery = z.infer<typeof rowsQuerySchema>;

/** A base64-encoded binary cell, with its decoded byte length. */
export const cellBytesSchema = z.object({
	$bytes: z.string(),
	length: z.number().int(),
});

export const cellValueSchema: z.ZodType<CellValue> = z.lazy(() =>
	z.union([
		z.null(),
		z.string(),
		z.number(),
		z.boolean(),
		cellBytesSchema,
		z.array(cellValueSchema),
		z.record(z.string(), cellValueSchema),
	]),
);

export type CellBytes = { $bytes: string; length: number };
export type CellValue =
	| null
	| string
	| number
	| boolean
	| CellBytes
	| CellValue[]
	| { [key: string]: CellValue };

export const rowsPageSchema = z.object({
	table: z.string(),
	schema: z.string(),
	columns: z.array(z.string()),
	rows: z.array(z.array(cellValueSchema)),
	/**
	 * The page size the lane actually applied. `rowsQuerySchema` caps the
	 * requested limit at `ROWS_LIMIT_MAX`, so an over-max request is an
	 * `invalid_query` 400 rather than a silently shortened page.
	 */
	limit: z.number().int(),
	offset: z.number().int(),
	tookMs: z.number(),
});
export type RowsPage = z.infer<typeof rowsPageSchema>;

export const rowCountSchema = z.object({
	table: z.string(),
	schema: z.string(),
	count: z.number().int(),
	tookMs: z.number(),
});
export type RowCount = z.infer<typeof rowCountSchema>;

/**
 * The SQL console (Layer B, phase 8). Read-only this phase: the console runs
 * SELECT and EXPLAIN, and the fence is postgres' own `begin read only` on a
 * pinned connection (`executor.ts`), not the keyword check in `run.ts`.
 */
export const QUERY_SQL_MAX_CHARS = 100_000;
export const QUERY_STATEMENTS_MAX = 10;
export const QUERY_ROWS_MAX = 500;
export const QUERY_TIMEOUT_MS_DEFAULT = 10_000;
export const QUERY_TIMEOUT_MS_MAX = 30_000;

/**
 * How many console runs may be in flight at once, across every tab and every
 * caller holding the pairing token. Each run pins one connection of the app's
 * pool for its whole document, and that pool belongs to the app Studio booted,
 * not to Studio: a default `pg` pool is ten connections, and the client's
 * single-run guard is a `useRef` in one tab, so nothing below it stops a
 * second tab from doubling the hold. Two covers the honest two-tab case,
 * leaves the out-of-band cancel — which needs a connection of its own — room
 * to get one, and bounds the console's worst case at three of ten.
 */
export const QUERY_RUNS_MAX = 2;

/**
 * The whole-run ceiling. `timeoutMs` bounds ONE statement, so a document of
 * {@link QUERY_STATEMENTS_MAX} statements at {@link QUERY_TIMEOUT_MS_MAX} each
 * holds a pooled connection for five minutes — a bound so far above what a
 * console run means that it is not one. A minute is two full-length statements
 * or ten short ones; past it the run is over, and the connection goes back to
 * the app. It is a ceiling, not a budget: a run whose statements finish sooner
 * never meets it.
 */
export const QUERY_RUN_TIMEOUT_MS = 60_000;

/**
 * Bytes one run's whole {@link QueryResult} may carry, spent across every
 * statement in the document. {@link QUERY_ROWS_MAX} bounds the row COUNT, and
 * a single postgres value may be 1 GB: 500 rows of `bytea` is a payload with
 * no bound at all, and the console pays for it several times over — base64
 * inflates it by 4/3, `JSON.stringify` copies the lot again. Eight MiB is past
 * any grid a person reads and still an order of magnitude under the heap a
 * connector may spend answering one request.
 */
export const QUERY_BYTES_MAX = 8 * 1024 * 1024;

export const queryRequestSchema = z.object({
	sql: z.string().min(1).max(QUERY_SQL_MAX_CHARS),
	/**
	 * The caller's id for this run, and the only handle `/cancel` has. The
	 * client generates it; the lane refuses a second run under the same id
	 * while the first is in flight.
	 */
	runId: z.string().min(8).max(64),
	timeoutMs: z.number().int().positive().max(QUERY_TIMEOUT_MS_MAX).optional(),
	rowLimit: z.number().int().positive().max(QUERY_ROWS_MAX).optional(),
	/**
	 * The token a `confirmation_required` reply issued for this exact
	 * document. Absent on the first ask, which is what makes that ask a
	 * preview and not a write.
	 */
	confirmationToken: z.string().min(16).max(64).optional(),
});
export type QueryRequest = z.infer<typeof queryRequestSchema>;

export const cancelRequestSchema = z.object({
	runId: z.string().min(8).max(64),
});
export type CancelRequest = z.infer<typeof cancelRequestSchema>;

/**
 * `false` when there was nothing left to stop — a late click, not an error.
 * The dividing instant is the run's `commit`: before it, a cancel rolls the
 * transaction back and the run rejects with `cancelled`; from it on, the run
 * is no longer cancellable, because postgres may have committed by the time a
 * cancel of the commit itself landed and nobody could then tell which
 * happened. `true` therefore means this run will reject with `cancelled`.
 */
export const cancelResultSchema = z.object({ cancelled: z.boolean() });
export type CancelResult = z.infer<typeof cancelResultSchema>;

/**
 * The DML kinds the console runs after a confirmation. The boundary of this
 * phase: everything else a statement could be is not DML, and stays refused
 * with `write_statement`.
 */
export const writeKindSchema = z.enum(["insert", "update", "delete"]);
export type WriteKind = z.infer<typeof writeKindSchema>;

/**
 * What a statement produced. `empty` is a comment-only statement: it is kept in
 * the results so the indexes line up with the document, and it is never sent to
 * the database. `explain` carries its plan as the single cell of a single row
 * (`columns: ["plan"]`), already normalized into {@link ExplainNode}s. `write`
 * is a DML statement that ran confirmed and alone, outside the read
 * transaction; its `RETURNING` output is ordinary `rows`, and
 * {@link StatementResult.write} carries what it did.
 */
export const statementKindSchema = z.enum([
	"rows",
	"explain",
	"empty",
	"write",
]);
export type StatementKind = z.infer<typeof statementKindSchema>;

/** Where a statement sits in the document the caller submitted, 1-based lines. */
export const statementLocationSchema = z.object({
	index: z.number().int().nonnegative(),
	startLine: z.number().int().positive(),
	endLine: z.number().int().positive(),
});
export type StatementLocation = z.infer<typeof statementLocationSchema>;

export const statementResultSchema = statementLocationSchema.extend({
	sql: z.string(),
	kind: statementKindSchema,
	/**
	 * Present iff `kind === "write"`: the confirmed statement's kind, its
	 * parsed target tables, and `applied` — the count the command tag
	 * reported. Rows RETURNED are ordinary `rows` above, not this count.
	 */
	write: z
		.object({
			kind: writeKindSchema,
			tables: z.array(z.string()),
			applied: z.number().int().nonnegative(),
		})
		.optional(),
	columns: z.array(z.string()),
	rows: z.array(z.array(cellValueSchema)),
	/** Rows in this payload — the capped count when `truncated`. */
	rowCount: z.number().int().nonnegative(),
	truncated: z.boolean(),
	/**
	 * Which cap bit, absent when nothing did. The two mean different things to
	 * a reader and are fixed by different edits: `rows` is
	 * {@link QUERY_ROWS_MAX} — more rows existed and the page stops there, so
	 * a narrower `where` or a smaller limit is the answer. `bytes` is
	 * {@link QUERY_BYTES_MAX}, the run's byte budget: what came back was too
	 * large to carry, the rows past the budget are not in `rowCount` either,
	 * and the answer is a narrower projection — dropping the `bytea` column,
	 * not asking for fewer rows.
	 */
	truncatedBy: z.enum(["rows", "bytes"]).optional(),
	tookMs: z.number().nonnegative(),
});
export type StatementResult = z.infer<typeof statementResultSchema>;

export const queryResultSchema = z.object({
	statements: z.array(statementResultSchema),
	totalMs: z.number().nonnegative(),
});
export type QueryResult = z.infer<typeof queryResultSchema>;

/**
 * One write statement of the preview a `confirmation_required` reply carries:
 * its kind, its parsed target tables, and its exact text — parsed by the
 * classifier, never executed, so the reader confirms what they wrote and not
 * an estimate the planner would have had to run the statement to make.
 */
export const writePreviewStatementSchema = z.object({
	index: z.number().int().nonnegative(), // matches statementLocationSchema
	kind: writeKindSchema,
	tables: z.array(z.string()).min(1), // parsed targets, unquoted, lowercase
	sql: z.string(),
});
export type WritePreviewStatement = z.infer<typeof writePreviewStatementSchema>;

/**
 * The handshake payload: what the token will run once confirmed, and until
 * when. Single-use and bound to the exact document text, which is what makes
 * the confirming resubmission a write the server asked for rather than a
 * boolean anyone could type.
 */
export const writePreviewSchema = z.object({
	statements: z.array(writePreviewStatementSchema).min(1),
	token: z.string().min(16).max(64),
	expiresAt: z.number().int().positive(), // epoch ms
});
export type WritePreview = z.infer<typeof writePreviewSchema>;

/**
 * One node of a postgres plan, normalized so the UI never reads postgres' own
 * key names. `actualMs` is inclusive wall time already multiplied by loops;
 * `rowsPlanned`/`rowsActual` stay per-loop as postgres reports them. Every
 * measured field is null for a plan taken without ANALYZE.
 */
export type ExplainNode = {
	/** e.g. `Seq Scan on customers`, `Index Scan using customers_pkey on customers`. */
	label: string;
	costTotal: number | null;
	rowsPlanned: number | null;
	rowsActual: number | null;
	actualMs: number | null;
	/**
	 * How the node hangs off its parent, as postgres names it — `Outer`,
	 * `Inner`, `InitPlan`, `SubPlan`, `Member` — and null on the root, which
	 * has no parent and carries no such key.
	 */
	parentRelationship: string | null;
	/**
	 * The branch's own name where it has one: `CTE big`, `InitPlan 1 (returns
	 * $0)`, `SubPlan 1`. A `CTE …` name marks the one branch whose time is
	 * also counted inside every `CTE Scan` that reads it, so a self-time
	 * calculation must not subtract it twice.
	 */
	subplanName: string | null;
	/** Display lines: `Filter: …`, `Buffers: shared hit=…`, `Loops: …`. */
	detail: string[];
	children: ExplainNode[];
};

export const explainNodeSchema: z.ZodType<ExplainNode> = z.lazy(() =>
	z.object({
		label: z.string(),
		costTotal: z.number().nullable(),
		rowsPlanned: z.number().nullable(),
		rowsActual: z.number().nullable(),
		actualMs: z.number().nullable(),
		parentRelationship: z.string().nullable(),
		subplanName: z.string().nullable(),
		detail: z.array(z.string()),
		children: z.array(explainNodeSchema),
	}),
);

/**
 * Errors the lane reports with a stable code so the UI can explain them
 * instead of showing a raw driver message:
 * - `no_sql_access`: the app passed an adapter factory, so no driver survives
 *   on `options.database` and raw reads are impossible.
 * - `unsupported_dialect`: the driver is not one the lane can read.
 * - `unknown_table` / `unknown_column`: identifier not in the snapshot.
 * - `timeout`: the statement exceeded the lane's timeout.
 * - `query_failed`: the database rejected the query.
 * - `too_many_statements`: the console document holds more statements than one
 *   run may carry.
 * - `confirmation_required`: the document holds DML, so this reply is its
 *   preview with a token; the write runs only when the same document comes
 *   back carrying that token.
 * - `confirmation_expired`: the token is past its TTL or was already consumed;
 *   the next run re-previews.
 * - `schema_drift`: the schema hash moved between preview and confirmation;
 *   nothing ran, and the answer is a reload.
 * - `read_only_connector`: the connector serves reads only, so no write
 *   handshake starts.
 * - `write_statement`: the statement is not DML — DDL, transaction control,
 *   locking reads, `SELECT … INTO` — and the console refuses it. The refusal
 *   happens before the statement is sent; the fence behind it is postgres'
 *   own `begin read only`.
 * - `cancelled`: the caller cancelled this run through `/cancel`, or closed the
 *   socket it was running on.
 */
export const databaseErrorCodeSchema = z.enum([
	"no_sql_access",
	"unsupported_dialect",
	"unknown_table",
	"unknown_column",
	"invalid_query",
	"timeout",
	"query_failed",
	"too_many_statements",
	"confirmation_required",
	"confirmation_expired",
	"schema_drift",
	"read_only_connector",
	"write_statement",
	"cancelled",
]);
export type DatabaseErrorCode = z.infer<typeof databaseErrorCodeSchema>;

export const databaseErrorSchema = z.object({
	code: databaseErrorCodeSchema,
	message: z.string(),
	/**
	 * Which statement of a console run failed, when the failure belongs to one.
	 * The editor underlines this range; no other lane populates it.
	 */
	statement: statementLocationSchema.optional(),
	/**
	 * What a `confirmation_required` reply offers to confirm; no other code
	 * populates it. The resubmission carrying the preview's token is the only
	 * path to a write.
	 */
	preview: writePreviewSchema.optional(),
	/**
	 * The results that had already answered when a run died mid-document —
	 * reads and writes, in document order. A refusal that executed nothing
	 * carries nothing.
	 */
	statements: z.array(statementResultSchema).optional(),
});
export type DatabaseErrorBody = z.infer<typeof databaseErrorSchema>;

/** Serialize a rows query into the shareable query string the routes accept. */
export const encodeRowsQuery = (query: RowsQuery): string => {
	const params = new URLSearchParams();
	params.set("table", query.table);
	params.set("schema", query.schema);
	params.set("limit", String(query.limit));
	params.set("offset", String(query.offset));
	if (query.sort !== undefined) {
		params.set("sort", `${query.sort.column}:${query.sort.direction}`);
	}
	for (const filter of query.filters) {
		const value = UNARY_OPERATORS.includes(filter.operator)
			? ""
			: (filter.value ?? "");
		params.append("filter", `${filter.column}:${filter.operator}:${value}`);
	}
	return params.toString();
};

/** Parse the query string produced by `encodeRowsQuery`. */
export const decodeRowsQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<RowsQuery> => {
	const filters: RowFilter[] = [];
	for (const raw of params.getAll("filter")) {
		// `column:operator:value` — the value may itself contain colons.
		const firstColon = raw.indexOf(":");
		const secondColon = raw.indexOf(":", firstColon + 1);
		if (firstColon === -1 || secondColon === -1) continue;
		filters.push({
			column: raw.slice(0, firstColon),
			// SAFETY: the slice is an unvalidated string; `rowsQuerySchema` below
			// rejects anything outside the operator enum, so a bad value fails
			// the parse rather than reaching the query builder.
			operator: raw.slice(firstColon + 1, secondColon) as FilterOperator,
			value: raw.slice(secondColon + 1),
		});
	}

	const sortRaw = params.get("sort");
	const sortColon = sortRaw === null ? -1 : sortRaw.lastIndexOf(":");

	return rowsQuerySchema.safeParse({
		table: params.get("table") ?? undefined,
		schema: params.get("schema") ?? undefined,
		limit:
			params.get("limit") === null ? undefined : Number(params.get("limit")),
		offset:
			params.get("offset") === null ? undefined : Number(params.get("offset")),
		sort:
			sortRaw === null || sortColon === -1
				? undefined
				: {
						column: sortRaw.slice(0, sortColon),
						direction: sortRaw.slice(sortColon + 1),
					},
		filters,
	});
};
