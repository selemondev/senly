import { REGISTRY_TABLE } from "../registry.js";
import type {
	LiveColumn,
	LiveConstraint,
	LiveIndex,
	LiveTable,
	QueryFn,
	QueryRow,
	QueryValue,
} from "./index.js";

/** Groups catalog rows into tables, keeping first-seen table order; rows for tables without columns are dropped. */
export const groupTables = (rows: {
	columns: { table: string; column: LiveColumn }[];
	indexes: { table: string; index: LiveIndex }[];
	constraints: { table: string; constraint: LiveConstraint }[];
	triggers: { table: string; trigger: string; body: string | null }[];
}): LiveTable[] => {
	const tables = new Map<string, LiveTable>();
	for (const { table, column } of rows.columns) {
		let entry = tables.get(table);
		if (!entry) {
			entry = {
				name: table,
				columns: [],
				indexes: [],
				constraints: [],
				triggers: [],
			};
			tables.set(table, entry);
		}
		entry.columns.push(column);
	}
	for (const { table, index } of rows.indexes) {
		tables.get(table)?.indexes.push(index);
	}
	for (const { table, constraint } of rows.constraints) {
		tables.get(table)?.constraints.push(constraint);
	}
	for (const { table, trigger, body } of rows.triggers) {
		const entry = tables.get(table);
		if (!entry) continue;
		entry.triggers.push(trigger);
		if (body !== null) (entry.triggerBodies ??= {})[trigger] = body;
	}
	return [...tables.values()];
};

const runtimeTag = (value: QueryValue): string =>
	Object.prototype.toString.call(value);

const isString = (value: QueryValue): value is string =>
	runtimeTag(value) === "[object String]";

const isNumberOrBigInt = (value: QueryValue): value is number | bigint => {
	const tag = runtimeTag(value);
	return tag === "[object Number]" || tag === "[object BigInt]";
};

/** Reads a catalog field whatever case the driver returns its name in. */
export const field = (row: QueryRow, name: string): QueryValue =>
	row[name] ?? row[name.toUpperCase()];

export const text = (row: QueryRow, name: string): string => {
	const value = field(row, name);
	if (isString(value)) return value;
	if (isNumberOrBigInt(value)) {
		return String(value);
	}
	if (value instanceof Uint8Array) return new TextDecoder().decode(value);
	throw new Error(
		`Catalog row is missing "${name}": ${JSON.stringify(row, (_, v) => (Object.prototype.toString.call(v) === "[object BigInt]" ? String(v) : v))}`,
	);
};

export const optionalText = (row: QueryRow, name: string): string | null =>
	field(row, name) == null ? null : text(row, name);

export const readRegistry = async (
	query: QueryFn,
	columns: QueryRow[],
): Promise<{
	columns: QueryRow[];
	owners: Record<string, string> | null;
}> => {
	const declared = columns.filter(
		(row) => text(row, "table_name") !== REGISTRY_TABLE,
	);
	if (declared.length === columns.length) return { columns, owners: null };
	const registry = await query(
		`select table_name as table_name, owner as owner from ${REGISTRY_TABLE}`,
	);
	return {
		columns: declared,
		owners: Object.fromEntries(
			registry.rows.map((row) => [text(row, "table_name"), text(row, "owner")]),
		),
	};
};
