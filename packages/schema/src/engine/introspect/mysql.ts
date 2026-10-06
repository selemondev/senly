import type { LiveIndex, LiveTable, QueryFn } from "./index.js";
import { field, groupTables, optionalText, text } from "./rows.js";

const columnsSQL = (
	schema: string,
) => `select c.table_name as table_name, c.column_name as column_name,
  c.column_type as column_type, c.is_nullable as is_nullable, c.column_default as column_default
from information_schema.columns c
join information_schema.tables t
  on t.table_schema = c.table_schema and t.table_name = c.table_name
where c.table_schema = ${schema} and t.table_type = 'BASE TABLE'
order by c.table_name, c.ordinal_position`;

const statisticsSQL = (
	schema: string,
) => `select table_name as table_name, index_name as index_name,
  non_unique as non_unique, column_name as column_name, expression as expression
from information_schema.statistics
where table_schema = ${schema}
order by table_name, index_name, seq_in_index`;

/** Drops the integer display widths MySQL before 8.0.19 reports; `tinyint(1)` stays, it is how booleans read back. */
const columnType = (raw: string): string => {
	const labelled = /^(enum|set)\(/i.exec(raw);
	if (labelled?.[1]) {
		// Labels are case-sensitive data, so only the keyword is lowercased.
		return `${labelled[1].toLowerCase()}${raw.slice(labelled[1].length)}`;
	}
	const type = raw.toLowerCase();
	if (type.startsWith("tinyint(1)")) return type;
	return type.replace(
		/^(tinyint|smallint|mediumint|int|integer|bigint)\(\d+\)/,
		"$1",
	);
};

export const introspectMysql = async (
	query: QueryFn,
	schema: string | undefined,
): Promise<LiveTable[]> => {
	const target = schema === undefined ? "database()" : "?";
	const params = schema === undefined ? undefined : [schema];
	const [columns, statistics] = await Promise.all([
		query(columnsSQL(target), params),
		query(statisticsSQL(target), params),
	]);

	// Statistics hold one row per key part, so parts gather under their index in key order.
	const indexes = new Map<string, { table: string; index: LiveIndex }>();
	for (const row of statistics.rows) {
		const table = text(row, "table_name");
		const name = text(row, "index_name");
		const key = `${table}\u0000${name}`;
		let entry = indexes.get(key);
		if (!entry) {
			entry = {
				table,
				index: {
					name,
					columns: [],
					unique: Number(field(row, "non_unique")) === 0,
				},
			};
			indexes.set(key, entry);
		}
		entry.index.columns.push(
			optionalText(row, "column_name") ?? text(row, "expression"),
		);
	}

	return groupTables(
		columns.rows.map((row) => ({
			table: text(row, "table_name"),
			column: {
				name: text(row, "column_name"),
				type: columnType(text(row, "column_type")),
				nullable: text(row, "is_nullable").toUpperCase() === "YES",
				default: optionalText(row, "column_default"),
			},
		})),
		[...indexes.values()],
	);
};
