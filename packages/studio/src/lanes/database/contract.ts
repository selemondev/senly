import * as z from "zod";

export const DATABASE_LANE_BASE = "/api/studio/database";

export const databaseDialectSchema = z.enum(["postgres", "mysql"]);
export type DatabaseDialect = z.infer<typeof databaseDialectSchema>;

export const columnMetaSchema = z.object({
	name: z.string(),
	dataType: z.string(),
	nullable: z.boolean(),
	isPrimaryKey: z.boolean(),
	isUnique: z.boolean(),
	hasDefault: z.boolean(),
	defaultExpression: z.string().nullable(),
	isGenerated: z.boolean(),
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
	approximateRowCount: z.number().int().nullable(),
	senlyOwned: z.boolean(),
});
export type TableMeta = z.infer<typeof tableMetaSchema>;

export const schemaSnapshotSchema = z.object({
	dialect: databaseDialectSchema,
	tables: z.array(tableMetaSchema),
	capturedAt: z.string(),
	readOnly: z.boolean(),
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

export const QUERY_SQL_MAX_CHARS = 100_000;
export const QUERY_STATEMENTS_MAX = 10;
export const QUERY_ROWS_MAX = 500;
export const QUERY_TIMEOUT_MS_DEFAULT = 10_000;
export const QUERY_TIMEOUT_MS_MAX = 30_000;

export const QUERY_RUNS_MAX = 2;

export const QUERY_RUN_TIMEOUT_MS = 60_000;

export const QUERY_BYTES_MAX = 8 * 1024 * 1024;

export const queryRequestSchema = z.object({
	sql: z.string().min(1).max(QUERY_SQL_MAX_CHARS),
	runId: z.string().min(8).max(64),
	timeoutMs: z.number().int().positive().max(QUERY_TIMEOUT_MS_MAX).optional(),
	rowLimit: z.number().int().positive().max(QUERY_ROWS_MAX).optional(),
	confirmationToken: z.string().min(16).max(64).optional(),
});
export type QueryRequest = z.infer<typeof queryRequestSchema>;

export const cancelRequestSchema = z.object({
	runId: z.string().min(8).max(64),
});
export type CancelRequest = z.infer<typeof cancelRequestSchema>;

export const cancelResultSchema = z.object({ cancelled: z.boolean() });
export type CancelResult = z.infer<typeof cancelResultSchema>;

export const writeKindSchema = z.enum(["insert", "update", "delete"]);
export type WriteKind = z.infer<typeof writeKindSchema>;

export const statementKindSchema = z.enum([
	"rows",
	"explain",
	"empty",
	"write",
]);
export type StatementKind = z.infer<typeof statementKindSchema>;

export const statementLocationSchema = z.object({
	index: z.number().int().nonnegative(),
	startLine: z.number().int().positive(),
	endLine: z.number().int().positive(),
});
export type StatementLocation = z.infer<typeof statementLocationSchema>;

export const statementResultSchema = statementLocationSchema.extend({
	sql: z.string(),
	kind: statementKindSchema,
	write: z
		.object({
			kind: writeKindSchema,
			tables: z.array(z.string()),
			applied: z.number().int().nonnegative(),
		})
		.optional(),
	columns: z.array(z.string()),
	columnTypes: z.array(z.string().nullable()).optional(),
	rows: z.array(z.array(cellValueSchema)),
	rowCount: z.number().int().nonnegative(),
	truncated: z.boolean(),
	truncatedBy: z.enum(["rows", "bytes"]).optional(),
	tookMs: z.number().nonnegative(),
});
export type StatementResult = z.infer<typeof statementResultSchema>;

export const queryResultSchema = z.object({
	statements: z.array(statementResultSchema),
	totalMs: z.number().nonnegative(),
});
export type QueryResult = z.infer<typeof queryResultSchema>;

export const writePreviewStatementSchema = z.object({
	index: z.number().int().nonnegative(),
	kind: writeKindSchema,
	tables: z.array(z.string()).min(1),
	sql: z.string(),
});
export type WritePreviewStatement = z.infer<typeof writePreviewStatementSchema>;

export const writePreviewSchema = z.object({
	statements: z.array(writePreviewStatementSchema).min(1),
	token: z.string().min(16).max(64),
	expiresAt: z.number().int().positive(),
});
export type WritePreview = z.infer<typeof writePreviewSchema>;

export type ExplainNode = {
	label: string;
	costTotal: number | null;
	rowsPlanned: number | null;
	rowsActual: number | null;
	actualMs: number | null;
	parentRelationship: string | null;
	subplanName: string | null;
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

export const databaseErrorCodeSchema = z.enum([
	"no_sql_access",
	"unsupported_dialect",
	"console_unavailable",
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
	statement: statementLocationSchema.optional(),
	preview: writePreviewSchema.optional(),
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
	const filters: { column: string; operator: string; value: string }[] = [];
	for (const raw of params.getAll("filter")) {
		const firstColon = raw.indexOf(":");
		const secondColon = raw.indexOf(":", firstColon + 1);
		if (firstColon === -1 || secondColon === -1) continue;
		filters.push({
			column: raw.slice(0, firstColon),
			operator: raw.slice(firstColon + 1, secondColon),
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
