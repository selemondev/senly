// Identifiers are checked against the snapshot before quoting, and every value rides as a bind parameter,
// which is what makes a shareable filter URL safe.
import { elapsedSince, encodeCell } from "./cells";
import { ROWS_LIMIT_MAX, UNARY_OPERATORS } from "./contract";
import type {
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

export type CountQuery = Pick<RowsQuery, "table" | "schema" | "filters">;

const COMPARISONS: Partial<Record<FilterOperator, string>> = {
	eq: "=",
	ne: "<>",
	gt: ">",
	gte: ">=",
	lt: "<",
	lte: "<=",
};

/** Compared as text; other types bind untyped so Postgres coerces the literal the UI shows to the column type. */
const TEXTUAL_TYPES: Record<string, true> = {
	text: true,
	"character varying": true,
	character: true,
	citext: true,
	name: true,
};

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

/** `ilike` treats `%` and `_` as wildcards and `\` as its escape, so a search for `50%` must escape them. */
const escapeLike = (value: string): string =>
	value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");

/** Placeholders number from the running length of `params`, so the caller can push limit and offset afterwards. */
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

/** The primary key always breaks ties, because Postgres can reorder an unordered relation between pages. */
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

export const readRows = async (
	executor: SqlExecutor,
	snapshot: SchemaSnapshot,
	query: RowsQuery,
): Promise<RowsPage> => {
	const table = findTable(snapshot, query.schema, query.table);
	// The wire schema already rejects an over-max limit; this clamp stops an in-process caller widening the read.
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
