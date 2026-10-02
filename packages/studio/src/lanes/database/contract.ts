// Imported by both the connector and the UI, so this module holds only types and zod schemas.
// Cells travel JSON-safe; bigint and numeric go as decimal strings so precision survives.
import * as z from "zod";

export const DATABASE_LANE_BASE = "/api/studio/database";

/** Postgres only, because `KyselyDatabaseType` has one member. */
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
	/** Planner estimate; exact counts come from the count endpoint. */
	approximateRowCount: z.number().int().nullable(),
	/** True for tables declared by the instance's compiled schema (`senly.$schema`), false for host-app tables. */
	senlyOwned: z.boolean(),
});
export type TableMeta = z.infer<typeof tableMetaSchema>;

export const schemaSnapshotSchema = z.object({
	dialect: databaseDialectSchema,
	tables: z.array(tableMetaSchema),
	capturedAt: z.string(),
	/** Server-side read-only lane state, mirrored from the connector flags. */
	readOnly: z.boolean(),
	/** md5 of `dialect` and `tables`; a write token issued under one hash is refused once it changes. */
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
	/** The page size applied; an over-max request fails as `invalid_query` instead of being shortened. */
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

// The console's read fence is Postgres's `begin read only` on a pinned connection, not the keyword check in `run.ts`.
export const QUERY_SQL_MAX_CHARS = 100_000;
export const QUERY_STATEMENTS_MAX = 10;
export const QUERY_ROWS_MAX = 500;
export const QUERY_TIMEOUT_MS_DEFAULT = 10_000;
export const QUERY_TIMEOUT_MS_MAX = 30_000;

/** Console runs in flight across all callers; each pins a pool connection (`pg` defaults to ten) and cancel needs one more. */
export const QUERY_RUNS_MAX = 2;

/** Whole-run ceiling, since `timeoutMs` bounds one statement and a full document could otherwise hold a connection for five minutes. */
export const QUERY_RUN_TIMEOUT_MS = 60_000;

/** Byte budget for one run's whole result, because {@link QUERY_ROWS_MAX} caps only rows and one Postgres value can be 1 GB. */
export const QUERY_BYTES_MAX = 8 * 1024 * 1024;

export const queryRequestSchema = z.object({
	sql: z.string().min(1).max(QUERY_SQL_MAX_CHARS),
	/** Client-generated id and the only handle `/cancel` has; a second run under a live id is refused. */
	runId: z.string().min(8).max(64),
	timeoutMs: z.number().int().positive().max(QUERY_TIMEOUT_MS_MAX).optional(),
	rowLimit: z.number().int().positive().max(QUERY_ROWS_MAX).optional(),
	/** Token from a `confirmation_required` reply; without it the request is only a preview. */
	confirmationToken: z.string().min(16).max(64).optional(),
});
export type QueryRequest = z.infer<typeof queryRequestSchema>;

export const cancelRequestSchema = z.object({
	runId: z.string().min(8).max(64),
});
export type CancelRequest = z.infer<typeof cancelRequestSchema>;

/**
 * `true` means the run will reject with `cancelled`. A run that has sent `commit` is no longer
 * cancellable, because Postgres may already have committed.
 */
export const cancelResultSchema = z.object({ cancelled: z.boolean() });
export type CancelResult = z.infer<typeof cancelResultSchema>;

/** DML the console runs after confirmation; other non-read statements are refused with `write_statement`. */
export const writeKindSchema = z.enum(["insert", "update", "delete"]);
export type WriteKind = z.infer<typeof writeKindSchema>;

/**
 * `empty` is a comment-only statement, kept so indexes match the document and never sent.
 * `explain` carries its plan as one `plan` cell; `write` ran confirmed, outside the read transaction.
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
	/** Set only for `write`; `applied` is the command-tag count, not the RETURNING rows. */
	write: z
		.object({
			kind: writeKindSchema,
			tables: z.array(z.string()),
			applied: z.number().int().nonnegative(),
		})
		.optional(),
	columns: z.array(z.string()),
	/**
	 * "timestamp" where the driver returned Date values, else null; derived from values because kysely reports no field types.
	 * Optional because the hosted UI also reads results from older connectors.
	 */
	columnTypes: z.array(z.string().nullable()).optional(),
	rows: z.array(z.array(cellValueSchema)),
	/** Rows in this payload — the capped count when `truncated`. */
	rowCount: z.number().int().nonnegative(),
	truncated: z.boolean(),
	/** Which cap cut the rows; with `bytes`, rows past the budget are not in `rowCount` either. */
	truncatedBy: z.enum(["rows", "bytes"]).optional(),
	tookMs: z.number().nonnegative(),
});
export type StatementResult = z.infer<typeof statementResultSchema>;

export const queryResultSchema = z.object({
	statements: z.array(statementResultSchema),
	totalMs: z.number().nonnegative(),
});
export type QueryResult = z.infer<typeof queryResultSchema>;

/** One write in a confirmation preview, parsed by the classifier and never executed. */
export const writePreviewStatementSchema = z.object({
	index: z.number().int().nonnegative(), // matches statementLocationSchema
	kind: writeKindSchema,
	tables: z.array(z.string()).min(1), // parsed targets, unquoted, lowercase
	sql: z.string(),
});
export type WritePreviewStatement = z.infer<typeof writePreviewStatementSchema>;

/** Single-use and bound to the exact document text, so a confirmed write is one the server asked for. */
export const writePreviewSchema = z.object({
	statements: z.array(writePreviewStatementSchema).min(1),
	token: z.string().min(16).max(64),
	expiresAt: z.number().int().positive(), // epoch ms
});
export type WritePreview = z.infer<typeof writePreviewSchema>;

/**
 * A Postgres plan node under lane-owned keys. `actualMs` is inclusive and multiplied by loops, row
 * counts stay per-loop, and measured fields are null without ANALYZE.
 */
export type ExplainNode = {
	/** e.g. `Seq Scan on customers`, `Index Scan using customers_pkey on customers`. */
	label: string;
	costTotal: number | null;
	rowsPlanned: number | null;
	rowsActual: number | null;
	actualMs: number | null;
	/** Postgres's link to the parent (`Outer`, `Inner`, `InitPlan`, `SubPlan`, `Member`); null on the root. */
	parentRelationship: string | null;
	/**
	 * Branch name such as `CTE big` or `SubPlan 1`. A CTE's time is also counted in every `CTE Scan`
	 * that reads it, so self time must not subtract it twice.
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
 * Stable codes the UI explains instead of showing raw driver messages.
 * - `no_sql_access`: the app passed an adapter factory, so no raw driver is available.
 * - `confirmation_expired`: the token is past its TTL or already used.
 * - `schema_drift`: the schema changed between preview and confirmation; nothing ran.
 * - `write_statement`: not DML (DDL, transaction control, locking reads, `SELECT … INTO`), refused before it is sent.
 * - `cancelled`: the caller called `/cancel` or closed the socket.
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
	/** The failed console statement, for the editor to underline; only the console sets it. */
	statement: statementLocationSchema.optional(),
	/** Set only on `confirmation_required`; resubmitting with its token is the only path to a write. */
	preview: writePreviewSchema.optional(),
	/** Results already returned when a run died mid-document, in document order. */
	statements: z.array(statementResultSchema).optional(),
});
export type DatabaseErrorBody = z.infer<typeof databaseErrorSchema>;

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
			// SAFETY: `rowsQuerySchema` below rejects anything outside the operator enum.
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
