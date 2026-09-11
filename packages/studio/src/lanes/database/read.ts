/**
 * Row reads: the paged `select` and the exact `count` behind the explorer's
 * grid.
 *
 * Two rules hold the whole file up. Identifiers are validated against the
 * captured snapshot before they are quoted into the statement, so a table or
 * column the database does not have can never reach postgres. Values are never
 * interpolated — every filter value, the limit and the offset ride as bind
 * parameters, which is what makes a shareable filter URL safe.
 */
import { ROWS_LIMIT_MAX, UNARY_OPERATORS } from "./contract";
import type {
	CellValue,
	ColumnMeta,
	FilterOperator,
	RowCount,
	RowFilter,
	RowsPage,
	RowsQuery,
	SchemaSnapshot,
	TableMeta,
} from "./contract";
import { StudioDatabaseError } from "./errors";
import type { SqlExecutor } from "./executor";

/** What `count` needs from a rows query: no paging, no sort. */
export type CountQuery = Pick<RowsQuery, "table" | "schema" | "filters">;

/** The operators that compare; `contains`/`starts_with`/unary live apart. */
const COMPARISONS: Partial<Record<FilterOperator, string>> = {
	eq: "=",
	ne: "<>",
	gt: ">",
	gte: ">=",
	lt: "<",
	lte: "<=",
};

/**
 * Types where the wire's string value *is* the value, so both sides are
 * compared as text. Everything else binds the parameter untyped and lets
 * postgres coerce it to the column's type (uuid, timestamptz, enums, numbers
 * all parse the same literal the UI shows).
 */
const TEXTUAL_TYPES: Record<string, true> = {
	text: true,
	"character varying": true,
	character: true,
	citext: true,
	name: true,
};

/** Postgres identifier quoting: double any embedded double quote. */
const quote = (identifier: string): string =>
	`"${identifier.replaceAll('"', '""')}"`;

const findTable = (
	snapshot: SchemaSnapshot,
	schema: string,
	table: string,
): TableMeta => {
	const found = snapshot.tables.find(
		(candidate) => candidate.schema === schema && candidate.name === table,
	);
	if (found === undefined) {
		throw new StudioDatabaseError(
			"unknown_table",
			`"${schema}"."${table}" is not a table in this database. Reload the schema if you just created it.`,
		);
	}
	return found;
};

const findColumn = (table: TableMeta, column: string): ColumnMeta => {
	const found = table.columns.find((candidate) => candidate.name === column);
	if (found === undefined) {
		throw new StudioDatabaseError(
			"unknown_column",
			`"${column}" is not a column of "${table.schema}"."${table.name}".`,
		);
	}
	return found;
};

/**
 * `ilike` treats `%` and `_` as wildcards and `\` as its escape character, so
 * a user searching for a literal `50%` gets them escaped rather than matching
 * every row.
 */
const escapeLike = (value: string): string =>
	value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");

/**
 * Compile filters to a `where` fragment, appending each bound value to
 * `params`. Placeholders are numbered from the array's running length, so the
 * caller can keep pushing (limit, offset) afterwards.
 */
const buildWhere = (
	table: TableMeta,
	filters: readonly RowFilter[],
	params: unknown[],
): string => {
	const clauses: string[] = [];
	for (const filter of filters) {
		const column = findColumn(table, filter.column);
		const target = quote(column.name);

		if (UNARY_OPERATORS.includes(filter.operator)) {
			clauses.push(
				`${target} is ${filter.operator === "is_null" ? "null" : "not null"}`,
			);
			continue;
		}

		if (filter.value === undefined) {
			throw new StudioDatabaseError(
				"invalid_query",
				`the "${filter.operator}" filter on "${filter.column}" needs a value.`,
			);
		}

		if (filter.operator === "contains" || filter.operator === "starts_with") {
			const pattern = escapeLike(filter.value);
			params.push(
				filter.operator === "contains" ? `%${pattern}%` : `${pattern}%`,
			);
			// Cast to text so the pattern match works on any column type.
			clauses.push(`${target}::text ilike $${params.length}`);
			continue;
		}

		const comparison = COMPARISONS[filter.operator];
		if (comparison === undefined) {
			throw new StudioDatabaseError(
				"invalid_query",
				`unsupported filter operator "${filter.operator}".`,
			);
		}
		params.push(filter.value);
		clauses.push(
			TEXTUAL_TYPES[column.dataType] === true
				? `${target}::text ${comparison} $${params.length}::text`
				: `${target} ${comparison} $${params.length}`,
		);
	}
	return clauses.length === 0 ? "" : ` where ${clauses.join(" and ")}`;
};

/**
 * Paging over an unordered relation is meaningless — postgres may return the
 * same rows in a different order per page — so the primary key always breaks
 * ties, and carries the ordering on its own when the client sorts by nothing.
 */
const buildOrderBy = (table: TableMeta, sort: RowsQuery["sort"]): string => {
	const keys: string[] = [];
	if (sort !== undefined) {
		const column = findColumn(table, sort.column);
		keys.push(
			`${quote(column.name)} ${sort.direction === "desc" ? "desc" : "asc"}`,
		);
	}
	for (const key of table.primaryKey) {
		if (key !== sort?.column) keys.push(`${quote(key)} asc`);
	}
	return keys.length === 0 ? "" : ` order by ${keys.join(", ")}`;
};

/**
 * Encode a driver value as the JSON-safe cell the contract describes. The
 * driver has already told us what a value is: `Date` for timestamps, a decimal
 * string for `numeric`, `bigint` or a string for `int8`, bytes for `bytea`,
 * parsed objects for `json`/`jsonb`.
 */
const encodeCell = (value: unknown): CellValue => {
	if (value === null || value === undefined) return null;
	if (typeof value === "string" || typeof value === "boolean") return value;
	// NaN and ±Infinity (float8) have no JSON form; their text form does.
	if (typeof value === "number") {
		return Number.isFinite(value) ? value : String(value);
	}
	if (typeof value === "bigint") return value.toString();
	if (value instanceof Date) return value.toISOString();
	if (value instanceof Uint8Array) {
		return {
			$bytes: Buffer.from(
				value.buffer,
				value.byteOffset,
				value.byteLength,
			).toString("base64"),
			length: value.byteLength,
		};
	}
	if (Array.isArray(value)) return value.map(encodeCell);
	if (value instanceof Object) {
		const encoded: Record<string, CellValue> = {};
		for (const [key, nested] of Object.entries(value)) {
			encoded[key] = encodeCell(nested);
		}
		return encoded;
	}
	return String(value);
};

const elapsedSince = (started: number): number =>
	Math.round((performance.now() - started) * 10) / 10;

export const readRows = async (
	executor: SqlExecutor,
	snapshot: SchemaSnapshot,
	query: RowsQuery,
): Promise<RowsPage> => {
	const table = findTable(snapshot, query.schema, query.table);
	// The wire schema caps the limit, but a programmatic caller can ask for
	// more; the lane clamps and says so rather than rejecting the page.
	const limitClamped = query.limit > ROWS_LIMIT_MAX;
	const limit = Math.min(Math.max(Math.floor(query.limit), 1), ROWS_LIMIT_MAX);
	const offset = Math.max(Math.floor(query.offset), 0);

	const columns = [...table.columns].sort((a, b) => a.ordinal - b.ordinal);
	const params: unknown[] = [];
	const where = buildWhere(table, query.filters, params);
	const orderBy = buildOrderBy(table, query.sort);
	params.push(limit, offset);

	const text =
		`select ${columns.map((column) => quote(column.name)).join(", ")}` +
		` from ${quote(table.schema)}.${quote(table.name)}${where}${orderBy}` +
		` limit $${params.length - 1} offset $${params.length}`;

	const started = performance.now();
	const result = await executor.query<Record<string, unknown>>(text, params);

	return {
		table: table.name,
		schema: table.schema,
		columns: columns.map((column) => column.name),
		rows: result.rows.map((row) =>
			columns.map((column) => encodeCell(row[column.name])),
		),
		limit,
		offset,
		limitClamped,
		tookMs: elapsedSince(started),
	};
};

export const countRows = async (
	executor: SqlExecutor,
	snapshot: SchemaSnapshot,
	query: CountQuery,
): Promise<RowCount> => {
	const table = findTable(snapshot, query.schema, query.table);
	const params: unknown[] = [];
	const where = buildWhere(table, query.filters, params);
	const text = `select count(*) as total from ${quote(table.schema)}.${quote(table.name)}${where}`;

	const started = performance.now();
	const result = await executor.query<{ total: unknown }>(text, params);

	return {
		table: table.name,
		schema: table.schema,
		// `count(*)` is bigint: a string on `pg`, a BigInt on some drivers.
		count: Number(result.rows[0]?.total ?? 0),
		tookMs: elapsedSince(started),
	};
};
