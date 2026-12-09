import { tryNormalizePhoneNumber } from "@senly/core";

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

const TEXTUAL_TYPES = new Set([
	"text",
	"character varying",
	"character",
	"citext",
	"name",
]);

type SqlCellValue =
	| string
	| number
	| boolean
	| bigint
	| Date
	| Uint8Array
	| null
	| undefined
	| SqlCellValue[]
	| { [key: string]: SqlCellValue };

type SqlRow = Record<string, SqlCellValue>;

type Flavor = {
	quote(identifier: string): string;
	placeholder(position: number): string;
	likeEscape: string;
	contains(target: string, placeholder: string): string;
	equals(
		target: string,
		comparison: string,
		placeholder: string,
		column: ColumnMeta,
	): string;
	page(limit: number, offset: number, params: unknown[]): string;
};

const POSTGRES: Flavor = {
	quote: (identifier) => `"${identifier.replaceAll('"', '""')}"`,
	placeholder: (position) => `$${position}`,
	likeEscape: "\\",
	contains: (target, placeholder) => `${target}::text ilike ${placeholder}`,
	equals: (target, comparison, placeholder, column) =>
		TEXTUAL_TYPES.has(column.dataType)
			? `${target}::text ${comparison} ${placeholder}::text`
			: `${target} ${comparison} ${placeholder}`,
	page: (limit, offset, params) => {
		params.push(limit, offset);
		return ` limit $${params.length - 1} offset $${params.length}`;
	},
};

const MYSQL: Flavor = {
	quote: (identifier) => `\`${identifier.replaceAll("`", "``")}\``,
	placeholder: () => "?",
	likeEscape: "!",
	contains: (target, placeholder) =>
		`cast(${target} as char) like ${placeholder} escape '!'`,
	equals: (target, comparison, placeholder) =>
		`${target} ${comparison} ${placeholder}`,
	page: (limit, offset) => {
		if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(offset)) {
			throw new StudioDatabaseError(
				"invalid_query",
				"the page limit and offset must be whole numbers.",
			);
		}
		return ` limit ${limit} offset ${offset}`;
	},
};

const flavorOf = (executor: SqlExecutor): Flavor =>
	executor.dialect === "mysql" ? MYSQL : POSTGRES;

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

const escapeLike = (value: string, escape: string): string =>
	value
		.replaceAll(escape, escape + escape)
		.replaceAll("%", `${escape}%`)
		.replaceAll("_", `${escape}_`);

const buildWhere = (
	flavor: Flavor,
	table: TableMeta,
	filters: readonly RowFilter[],
	params: unknown[],
): string => {
	const clauses: string[] = [];
	for (const filter of filters) {
		const column = findColumn(table, filter.column);
		const target = flavor.quote(column.name);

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

		const value =
			table.senlyOwned &&
			table.name.endsWith("payment_attempts") &&
			column.name === "payer_identifier"
				? (tryNormalizePhoneNumber(filter.value) ?? filter.value)
				: filter.value;

		if (filter.operator === "contains" || filter.operator === "starts_with") {
			const pattern = escapeLike(value, flavor.likeEscape);
			params.push(
				filter.operator === "contains" ? `%${pattern}%` : `${pattern}%`,
			);
			clauses.push(flavor.contains(target, flavor.placeholder(params.length)));
			continue;
		}

		const comparison = COMPARISONS[filter.operator];
		if (comparison === undefined) {
			throw new StudioDatabaseError(
				"invalid_query",
				`unsupported filter operator "${filter.operator}".`,
			);
		}
		params.push(value);
		clauses.push(
			flavor.equals(
				target,
				comparison,
				flavor.placeholder(params.length),
				column,
			),
		);
	}
	return clauses.length === 0 ? "" : ` where ${clauses.join(" and ")}`;
};

const buildOrderBy = (
	flavor: Flavor,
	table: TableMeta,
	sort: RowsQuery["sort"],
): string => {
	const keys: string[] = [];
	if (sort !== undefined) {
		const column = findColumn(table, sort.column);
		keys.push(
			`${flavor.quote(column.name)} ${sort.direction === "desc" ? "desc" : "asc"}`,
		);
	}
	for (const key of table.primaryKey) {
		if (key !== sort?.column) keys.push(`${flavor.quote(key)} asc`);
	}
	return keys.length === 0 ? "" : ` order by ${keys.join(", ")}`;
};

export const readRows = async (
	executor: SqlExecutor,
	snapshot: SchemaSnapshot,
	query: RowsQuery,
): Promise<RowsPage> => {
	const flavor = flavorOf(executor);
	const table = findTable(snapshot, query.schema, query.table);
	const limit = Math.min(Math.max(Math.floor(query.limit), 1), ROWS_LIMIT_MAX);
	const offset = Math.max(Math.floor(query.offset), 0);

	const columns = [...table.columns].sort((a, b) => a.ordinal - b.ordinal);
	const params: unknown[] = [];
	const where = buildWhere(flavor, table, query.filters, params);
	const orderBy = buildOrderBy(flavor, table, query.sort);

	const text =
		`select ${columns.map((column) => flavor.quote(column.name)).join(", ")}` +
		` from ${flavor.quote(table.schema)}.${flavor.quote(table.name)}${where}${orderBy}` +
		flavor.page(limit, offset, params);

	const started = performance.now();
	const result = await executor.query<SqlRow>(text, params);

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
	const flavor = flavorOf(executor);
	const table = findTable(snapshot, query.schema, query.table);
	const params: unknown[] = [];
	const where = buildWhere(flavor, table, query.filters, params);
	const text = `select count(*) as total from ${flavor.quote(table.schema)}.${flavor.quote(table.name)}${where}`;

	const started = performance.now();
	const result = await executor.query<{ total: unknown }>(text, params);

	return {
		table: table.name,
		schema: table.schema,
		count: Number(result.rows[0]?.total ?? 0),
		tookMs: elapsedSince(started),
	};
};
