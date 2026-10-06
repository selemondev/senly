import type { LiveColumn, LiveIndex, LiveTable } from "./index.js";

/** Groups catalog rows into tables, keeping first-seen table order. */
export const groupTables = (
	columns: { table: string; column: LiveColumn }[],
	indexes: { table: string; index: LiveIndex }[],
): LiveTable[] => {
	const tables = new Map<string, LiveTable>();
	for (const { table, column } of columns) {
		let entry = tables.get(table);
		if (!entry) {
			entry = { name: table, columns: [], indexes: [] };
			tables.set(table, entry);
		}
		entry.columns.push(column);
	}
	for (const { table, index } of indexes) {
		tables.get(table)?.indexes.push(index);
	}
	return [...tables.values()];
};

/** Reads a catalog field whatever case the driver returns its name in. */
export const field = (row: Record<string, unknown>, name: string): unknown =>
	row[name] ?? row[name.toUpperCase()];

export const text = (row: Record<string, unknown>, name: string): string => {
	const value = field(row, name);
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "bigint") {
		return String(value);
	}
	if (value instanceof Uint8Array) return new TextDecoder().decode(value);
	throw new Error(
		`Catalog row is missing "${name}": ${JSON.stringify(row, (_, v) => (typeof v === "bigint" ? String(v) : v))}`,
	);
};

export const optionalText = (
	row: Record<string, unknown>,
	name: string,
): string | null => (field(row, name) == null ? null : text(row, name));
