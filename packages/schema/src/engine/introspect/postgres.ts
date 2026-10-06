import type { LiveIndex, LiveTable, QueryFn } from "./index.js";
import { groupTables, optionalText, text } from "./rows.js";

const columnsSQL = (
	schema: string,
) => `select c.table_name, c.column_name, c.data_type, c.udt_name,
  c.character_maximum_length, c.numeric_precision, c.numeric_scale, c.datetime_precision,
  c.is_nullable, c.column_default
from information_schema.columns c
join information_schema.tables t
  on t.table_schema = c.table_schema and t.table_name = c.table_name
where c.table_schema = ${schema} and t.table_type = 'BASE TABLE'
order by c.table_name, c.ordinal_position`;

const indexesSQL = (
	schema: string,
) => `select tablename as table_name, indexname as index_name, indexdef as index_def
from pg_indexes
where schemaname = ${schema}
order by tablename, indexname`;

/** Spells the type the way `format_type` does, which is what the generator's types compare against. */
const columnType = (row: Record<string, unknown>): string => {
	const dataType = text(row, "data_type").toLowerCase();
	const udt = text(row, "udt_name");
	if (dataType === "user-defined") return udt;
	if (dataType === "array") return `${udt.replace(/^_/, "")}[]`;
	if (dataType === "character varying" || dataType === "character") {
		const length = optionalText(row, "character_maximum_length");
		return length === null ? dataType : `${dataType}(${length})`;
	}
	if (dataType === "numeric") {
		const precision = optionalText(row, "numeric_precision");
		if (precision === null) return dataType;
		return `numeric(${precision},${optionalText(row, "numeric_scale") ?? "0"})`;
	}
	const temporal = /^(timestamp|time)( with(?:out)? time zone)$/.exec(dataType);
	if (temporal) {
		const precision = optionalText(row, "datetime_precision");
		return precision === null
			? dataType
			: `${temporal[1]}(${precision})${temporal[2]}`;
	}
	return dataType;
};

/** Splits `a, lower(b), c` on the commas outside parentheses. */
const splitKeyParts = (list: string): string[] => {
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	for (let index = 0; index < list.length; index += 1) {
		const char = list[index];
		if (char === "(") depth += 1;
		else if (char === ")") depth -= 1;
		else if (char === "," && depth === 0) {
			parts.push(list.slice(start, index).trim());
			start = index + 1;
		}
	}
	parts.push(list.slice(start).trim());
	return parts;
};

/** Reads the key parts out of `CREATE [UNIQUE] INDEX name ON tbl USING method (parts) ...`. */
const indexColumns = (definition: string): string[] => {
	const using = / USING \S+ \(/.exec(definition);
	if (!using) return [];
	const open = using.index + using[0].length;
	let depth = 1;
	let close = open;
	while (close < definition.length && depth > 0) {
		const char = definition[close];
		if (char === "(") depth += 1;
		else if (char === ")") depth -= 1;
		close += 1;
	}
	return splitKeyParts(definition.slice(open, close - 1)).map((part) => {
		const quoted = /^"((?:[^"]|"")+)"(?:\s|$)/.exec(part);
		if (quoted?.[1]) return quoted[1].replaceAll('""', '"');
		const bare = /^([A-Za-z_][A-Za-z0-9_$]*)(?:\s|$)/.exec(part);
		return bare?.[1] ?? part;
	});
};

export const introspectPostgres = async (
	query: QueryFn,
	schema: string | undefined,
): Promise<LiveTable[]> => {
	const target = schema === undefined ? "current_schema()" : "$1";
	const params = schema === undefined ? undefined : [schema];
	const [columns, indexes] = await Promise.all([
		query(columnsSQL(target), params),
		query(indexesSQL(target), params),
	]);
	return groupTables(
		columns.rows.map((row) => ({
			table: text(row, "table_name"),
			column: {
				name: text(row, "column_name"),
				type: columnType(row),
				nullable: text(row, "is_nullable").toUpperCase() === "YES",
				default: optionalText(row, "column_default"),
			},
		})),
		indexes.rows.map((row) => {
			const definition = text(row, "index_def");
			const index: LiveIndex = {
				name: text(row, "index_name"),
				columns: indexColumns(definition),
				unique: /^CREATE UNIQUE /i.test(definition),
			};
			return { table: text(row, "table_name"), index };
		}),
	);
};
