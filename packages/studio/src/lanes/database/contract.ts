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
 * Errors the lane reports with a stable code so the UI can explain them
 * instead of showing a raw driver message:
 * - `no_sql_access`: the app passed an adapter factory, so no driver survives
 *   on `options.database` and raw reads are impossible.
 * - `unsupported_dialect`: the driver is not one the lane can read.
 * - `unknown_table` / `unknown_column`: identifier not in the snapshot.
 * - `timeout`: the statement exceeded the lane's timeout.
 * - `query_failed`: the database rejected the query.
 */
export const databaseErrorCodeSchema = z.enum([
	"no_sql_access",
	"unsupported_dialect",
	"unknown_table",
	"unknown_column",
	"invalid_query",
	"timeout",
	"query_failed",
]);
export type DatabaseErrorCode = z.infer<typeof databaseErrorCodeSchema>;

export const databaseErrorSchema = z.object({
	code: databaseErrorCodeSchema,
	message: z.string(),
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
