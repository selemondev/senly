/**
 * Define the canonical schema shape used for cross-database comparison.
 * Equivalence is explicit because “the same logical schema” is policy, not a
 * raw deep-equality operation. Any difference outside these rules is reported.
 */
import type { ColumnIR, SchemaIR, TableIR } from "@/engine/ir";

export interface ObservedColumn {
	name: string;
	/** Raw type text as the server reports it. Kept for diagnostics. */
	rawType: string;
	/** The canonical type both targets are mapped into. See {@link canonicalType}. */
	type: string;
	nullable: boolean;
	hasDefault: boolean;
	primaryKey: boolean;
	autoIncrement: boolean;
}

export interface ObservedForeignKey {
	name: string;
	columns: string[];
	targetTable: string;
	targetColumns: string[];
	onDelete: string;
	onUpdate: string;
}

export interface ObservedTable {
	name: string;
	columns: ObservedColumn[];
	/** Unique key column lists, each sorted; the outer list sorted too. */
	uniques: string[][];
	foreignKeys: ObservedForeignKey[];
	/** Check constraint NAMES. Bodies are not comparable across dialects. */
	checks: string[];
}

export type Observed = Record<string, ObservedTable>;

/**
 * Collapse each target's type vocabulary onto one.
 *
 * Each merge below is an explicitly permitted cross-database difference:
 *
 *  - `jsonb` (PostgreSQL) ≈ `json` (MySQL)
 *  - `timestamptz` ≈ `timestamp`
 *  - `T[]` (PostgreSQL) ≈ `json` (MySQL)
 *  - `uuid` (PostgreSQL) ≈ `char(36)` (MySQL)
 *  - `bigserial` ≈ `bigint auto_increment`
 *  - a PostgreSQL named enum ≈ a MySQL inline enum
 *
 * `varchar` and `enum` remain distinct because they enforce different domains.
 */
export const canonicalType = (rawType: string): string => {
	const type = rawType.toLowerCase().trim();
	if (type.endsWith("[]") || type === "array") return "array-or-json";
	if (type === "json" || type === "jsonb") return "array-or-json";
	if (type === "uuid" || type === "char(36)") return "uuid";
	if (type.startsWith("timestamp") || type.startsWith("datetime"))
		return "timestamp";
	if (type === "bigserial" || type === "bigint" || type === "int8") {
		return "bigint";
	}
	if (type === "integer" || type === "int" || type === "int4") return "integer";
	if (type === "boolean" || type === "bool" || type === "tinyint(1)") {
		return "boolean";
	}
	if (type.startsWith("enum(")) return "enum";
	if (type === "user-defined") return "enum"; // postgres reports a named enum this way
	if (type.startsWith("varchar") || type === "character varying") {
		// Preserve declared widths because `varchar(200)` and `varchar(191)` are
		// observably different schemas.
		const width = /\((\d+)\)/.exec(type)?.[1];
		return width ? `varchar(${width})` : "varchar";
	}
	if (type === "text" || type === "longtext" || type === "mediumtext") {
		return "text";
	}
	if (type.startsWith("numeric") || type.startsWith("decimal"))
		return "decimal";
	if (type === "date") return "date";
	return type;
};

/** What the IR says the schema is, in the same normal form. */
export const expectedFromIR = (schema: SchemaIR): Observed => {
	const out: Observed = {};
	for (const table of schema.tables) {
		out[table.name.toLowerCase()] = {
			name: table.name,
			columns: Object.values(table.columns).map(expectedColumn),
			uniques: expectedUniques(table),
			foreignKeys: table.foreignKeys.map((foreignKey) => ({
				name: foreignKey.name,
				columns: foreignKey.columns.map((column) => column.name),
				targetTable: foreignKey.references.table,
				targetColumns: [...foreignKey.references.columns],
				onDelete: (foreignKey.onDelete ?? "no_action")
					.toUpperCase()
					.replace("_", " "),
				onUpdate: (foreignKey.onUpdate ?? "no_action")
					.toUpperCase()
					.replace("_", " "),
			})),
			checks: table.checks.map((check) => check.name).sort(),
		};
	}
	return out;
};

const expectedColumn = (column: ColumnIR): ObservedColumn => {
	const rawType = column.array
		? "array"
		: column.type === "id"
			? "bigint"
			: column.type === "string"
				? `varchar(${column.length ?? 191})`
				: column.type === "enum"
					? column.enumName
						? "enum"
						: `varchar(${column.length ?? 191})`
					: column.type;
	return {
		name: column.name,
		rawType,
		type: canonicalType(rawType),
		nullable: column.nullable,
		// Runtime-generated values do not reach DDL, so the expected database
		// default remains absent.
		hasDefault: column.default !== undefined,
		primaryKey: column.primaryKey,
		autoIncrement: column.autoIncrement,
	};
};

const expectedUniques = (table: TableIR): string[][] => {
	const out: string[][] = [];
	for (const column of Object.values(table.columns)) {
		if (column.unique) out.push([column.name]);
	}
	for (const unique of table.uniques) {
		// A partial unique is not a whole-table unique key on either target, so it
		// is excluded from the comparable set rather than compared unequal.
		if (unique.where) continue;
		out.push(unique.columns.map((column) => column.name).sort());
	}
	return sortKeyLists(out);
};

export const sortKeyLists = (lists: readonly string[][]): string[][] =>
	[...lists]
		.map((list) => [...list].sort())
		.sort((left, right) => left.join(",").localeCompare(right.join(",")));

export interface Difference {
	scope: string;
	message: string;
}

export interface CompareOptions {
	/**
	 * MySQL cannot distinguish column names by case. Case-sensitive comparison
	 * would therefore ask one target to report a distinction it cannot represent.
	 */
	foldCase?: boolean;
	/** Names of generated columns the MySQL emulation adds, which postgres lacks. */
	ignoreColumns?: (name: string) => boolean;
	/**
	 * Names of CHECK constraints the MySQL lowering adds, which postgres lacks
	 * because its own type system already enforces them.
	 */
	ignoreChecks?: (name: string) => boolean;
}

// The reserved-prefix validator prevents authored columns from matching this
// emulation filter, so user data cannot disappear from drift comparison.
const isEmulationColumn = (name: string): boolean => name.startsWith("senly_");

/**
 * Generated domain checks restate portable scalar domains not shared natively
 * by both targets. They are lowering artifacts, not authored constraints.
 * Authored names cannot use the reserved `senly_` prefix.
 */
const isEmulationCheck = (name: string): boolean =>
	name.startsWith("senly_enum_") || name.startsWith("senly_domain_");

export const compareObserved = (
	left: { label: string; observed: Observed },
	right: { label: string; observed: Observed },
	options: CompareOptions = {},
): Difference[] => {
	const differences: Difference[] = [];
	const ignore = options.ignoreColumns ?? isEmulationColumn;
	const ignoreCheck = options.ignoreChecks ?? isEmulationCheck;
	const key = (name: string): string =>
		options.foldCase === false ? name : name.toLowerCase();

	const leftTables = new Set(Object.keys(left.observed));
	const rightTables = new Set(Object.keys(right.observed));
	for (const table of leftTables) {
		if (!rightTables.has(table)) {
			differences.push({
				scope: table,
				message: `table present in ${left.label} and absent from ${right.label}`,
			});
		}
	}
	for (const table of rightTables) {
		if (!leftTables.has(table)) {
			differences.push({
				scope: table,
				message: `table present in ${right.label} and absent from ${left.label}`,
			});
		}
	}

	for (const tableName of leftTables) {
		const a = left.observed[tableName];
		const b = right.observed[tableName];
		if (!a || !b) continue;

		const columnsOf = (table: ObservedTable): Map<string, ObservedColumn> =>
			new Map(
				table.columns
					.filter((column) => !ignore(column.name))
					.map((column) => [key(column.name), column]),
			);
		const aColumns = columnsOf(a);
		const bColumns = columnsOf(b);

		for (const [name, column] of aColumns) {
			const other = bColumns.get(name);
			if (!other) {
				differences.push({
					scope: `${tableName}.${column.name}`,
					message: `column present in ${left.label} and absent from ${right.label}`,
				});
				continue;
			}
			if (column.type !== other.type) {
				differences.push({
					scope: `${tableName}.${column.name}`,
					message: `canonical type differs: ${left.label}=${column.type} (${column.rawType}) vs ${right.label}=${other.type} (${other.rawType})`,
				});
			}
			if (column.nullable !== other.nullable) {
				differences.push({
					scope: `${tableName}.${column.name}`,
					message: `nullability differs: ${left.label}=${column.nullable} vs ${right.label}=${other.nullable}`,
				});
			}
			if (column.primaryKey !== other.primaryKey) {
				differences.push({
					scope: `${tableName}.${column.name}`,
					message: `primary-key membership differs: ${left.label}=${column.primaryKey} vs ${right.label}=${other.primaryKey}`,
				});
			}
			if (column.hasDefault !== other.hasDefault) {
				differences.push({
					scope: `${tableName}.${column.name}`,
					message: `presence of a DEFAULT differs: ${left.label}=${column.hasDefault} vs ${right.label}=${other.hasDefault}`,
				});
			}
			if (column.autoIncrement !== other.autoIncrement) {
				differences.push({
					scope: `${tableName}.${column.name}`,
					message: `auto-increment differs: ${left.label}=${column.autoIncrement} vs ${right.label}=${other.autoIncrement}`,
				});
			}
		}
		for (const [name, column] of bColumns) {
			if (!aColumns.has(name)) {
				differences.push({
					scope: `${tableName}.${column.name}`,
					message: `column present in ${right.label} and absent from ${left.label}`,
				});
			}
		}

		const uniqueKey = (lists: string[][]): string =>
			sortKeyLists(
				lists.flatMap((list) => {
					const keys = list.flatMap((name) =>
						ignore(name) ? [] : [key(name)],
					);
					return keys.length > 0 ? [keys] : [];
				}),
			)
				.map((list) => list.join("+"))
				.join(" | ");
		if (uniqueKey(a.uniques) !== uniqueKey(b.uniques)) {
			differences.push({
				scope: tableName,
				message: `unique key set differs: ${left.label}=[${uniqueKey(a.uniques)}] vs ${right.label}=[${uniqueKey(b.uniques)}]`,
			});
		}

		// Referential actions define foreign-key behavior. Compare them so a
		// physical fallback cannot hide logical drift.
		const fkKey = (keys: ObservedForeignKey[]): string =>
			[...keys]
				.map(
					(foreignKey) =>
						`${foreignKey.name}:${foreignKey.columns.map(key).join("+")}→${key(foreignKey.targetTable)}.${foreignKey.targetColumns.map(key).join("+")} del=${foreignKey.onDelete} upd=${foreignKey.onUpdate}`,
				)
				.sort()
				.join(" | ");
		if (fkKey(a.foreignKeys) !== fkKey(b.foreignKeys)) {
			differences.push({
				scope: tableName,
				message: `foreign key set differs:\n    ${left.label}=[${fkKey(a.foreignKeys)}]\n    ${right.label}=[${fkKey(b.foreignKeys)}]`,
			});
		}

		const checkKey = (names: string[]): string =>
			names
				.flatMap((name) => (ignoreCheck(name) ? [] : [key(name)]))
				.sort()
				.join(" | ");
		if (checkKey(a.checks) !== checkKey(b.checks)) {
			differences.push({
				scope: tableName,
				message: `check constraint set differs: ${left.label}=[${checkKey(a.checks)}] vs ${right.label}=[${checkKey(b.checks)}]`,
			});
		}
	}

	return differences;
};

export const formatDifferences = (differences: readonly Difference[]): string =>
	differences
		.map((difference) => `  ${difference.scope}: ${difference.message}`)
		.join("\n");
