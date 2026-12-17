// PostgreSQL silently truncates names past 63 bytes, which can merge distinct objects, so nothing is truncated.

import { utf8ByteLength } from "../../internal/utf8.js";
import type { SchemaIssue, TableIR } from "../ir.js";
import { IDENTIFIER_MAX_LENGTH } from "./identifiers.js";

export const MYSQL_IDENTIFIER_LIMIT = 64;

/** Sanitizes a derived MySQL name without truncating, since truncation could make names collide. */
export const mysqlDerivedIdentifier = (name: string): string =>
	name.replace(/[^a-zA-Z0-9_]/g, "_");

/** PostgreSQL guard function, shared by every event on one table. */
export const guardFunctionName = (table: string): string =>
	`senly_guard_${table}`;

/** Guard trigger for one operation. `truncate` is the PostgreSQL-only one. */
export const guardTriggerName = (
	table: string,
	operation: "update" | "delete" | "truncate",
): string => `senly_guard_${table}_${operation}`;

/** MySQL trigger emulating a referential action, created on the parent table. */
export const mysqlForeignKeyTriggerName = (
	table: string,
	foreignKey: string,
	operation: "delete" | "update" = "delete",
): string => {
	const name = mysqlDerivedIdentifier(
		`senly_fk_${table}_${foreignKey}_${operation}`,
	);
	return name.length <= MYSQL_IDENTIFIER_LIMIT
		? name
		: `${name.slice(0, MYSQL_IDENTIFIER_LIMIT - 9)}_${fnv1a(`${foreignKey}.${operation}`)}`;
};

/** MySQL `tinyint` column standing in for a PostgreSQL partial-unique predicate. */
export const mysqlPredicateColumnName = (indexName: string): string =>
	mysqlDerivedIdentifier(`senly_${indexName}`);

/** MySQL `binary(32)` column retained for legacy over-wide unique keys. */
export const mysqlHashColumnName = (columnName: string): string =>
	mysqlDerivedIdentifier(`senly_hash_${columnName}`);

// Not collision-proof by design: `validateDerivedNames` refuses collisions, and `node:crypto` would tie the engine to Node.
const fnv1a = (value: string): string => {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
};

/** Empty child table whose foreign key makes MySQL reject TRUNCATE. */
export const mysqlTruncateGuardTableName = (table: string): string =>
	`senly_truncate_${fnv1a(table)}`;

export const mysqlTruncateGuardConstraintName = (table: string): string =>
	`senly_truncate_fk_${fnv1a(table)}`;

export const portableDomainCheckName = (
	table: string,
	column: string,
	type: string,
): string => `senly_domain_${fnv1a(`${table}.${column}.${type}`)}`;

/** MySQL CHECK that holds an enum domain even when a session turns strict mode off. */
export const mysqlEnumCheckName = (table: string, column: string): string => {
	const natural = mysqlDerivedIdentifier(`senly_enum_${table}_${column}`);
	if (natural.length <= MYSQL_IDENTIFIER_LIMIT) return natural;
	// "." can't appear in a sanitised name, so table "a_b" column "c" and table "a" column "b_c" hash apart.
	return `senly_enum_${fnv1a(`${table}.${column}`)}`;
};

export const columnIndexName = (table: string, column: string): string =>
	`${table}_${column}_idx`;

export interface DerivedName {
	name: string;
	kind: string;
	dialect: "postgres" | "mysql";
	limit: number;
	/** The authored identifier this name derives from, which is what the author renames. */
	source: string;
	/** A plain-language limit for the author, set when the budget is a stable public constraint. */
	rule?: string;
}

/** Longest table name a guard allows: 42 when it emits the PostgreSQL `_truncate` trigger, 44 for `freezeWhen()`. */
export const guardedTableNameLimit = (guard: {
	operations: readonly string[];
	predicate: { kind: string };
}): number => {
	const emitsTruncate =
		guard.predicate.kind === "all_rows" && guard.operations.includes("delete");
	return IDENTIFIER_MAX_LENGTH - (emitsTruncate ? 21 : 19);
};

const guardHelper = (guard: {
	operations: readonly string[];
	predicate: { kind: string };
}): string => {
	if (guard.predicate.kind === "old_column_in") return "freezeWhen()";
	return guard.operations.includes("update") ? "immutable()" : "undeletable()";
};

const guardNameRule = (guard: {
	operations: readonly string[];
	predicate: { kind: string };
}): string =>
	`A table declaring ${guardHelper(guard)} may be at most ${guardedTableNameLimit(guard)} characters: ` +
	`the guard derives "${guardFunctionName("<table>")}" and its triggers, the longest of which adds ` +
	`${IDENTIFIER_MAX_LENGTH - guardedTableNameLimit(guard)} characters, and PostgreSQL truncates any identifier ` +
	`over ${IDENTIFIER_MAX_LENGTH} bytes silently ` +
	`(https://www.postgresql.org/docs/current/sql-syntax-lexical.html).`;

export const derivedNamesForTable = (table: TableIR): DerivedName[] => {
	const out: DerivedName[] = [];
	const guard = table.mutationGuard;

	if (guard) {
		out.push({
			name: guardFunctionName(table.name),
			kind: "the PostgreSQL guard function",
			dialect: "postgres",
			limit: IDENTIFIER_MAX_LENGTH,
			source: table.name,
			rule: guardNameRule(guard),
		});
		const operations: ("update" | "delete" | "truncate")[] = [
			...guard.operations,
		];
		if (guard.operations.includes("delete")) {
			operations.push("truncate");
		}
		for (const operation of operations) {
			for (const dialect of ["postgres", "mysql"] as const) {
				// MySQL has no statement-level trigger for TRUNCATE.
				if (operation === "truncate" && dialect === "mysql") continue;
				out.push({
					name: guardTriggerName(table.name, operation),
					kind: `the ${dialect} guard trigger for ${operation.toUpperCase()}`,
					dialect,
					limit:
						dialect === "postgres"
							? IDENTIFIER_MAX_LENGTH
							: MYSQL_IDENTIFIER_LIMIT,
					source: table.name,
					rule: guardNameRule(guard),
				});
			}
		}
		if (guard.operations.includes("delete")) {
			out.push(
				{
					name: mysqlTruncateGuardTableName(table.name),
					kind: "the MySQL truncate-guard table",
					dialect: "mysql",
					limit: MYSQL_IDENTIFIER_LIMIT,
					source: table.name,
				},
				{
					name: mysqlTruncateGuardConstraintName(table.name),
					kind: "the MySQL truncate-guard foreign key",
					dialect: "mysql",
					limit: MYSQL_IDENTIFIER_LIMIT,
					source: table.name,
				},
			);
		}
	}

	for (const foreignKey of table.foreignKeys) {
		for (const [operation, action] of [
			["delete", foreignKey.onDelete],
			["update", foreignKey.onUpdate],
		] as const) {
			if (action !== "set_null" && action !== "cascade") continue;
			out.push({
				name: mysqlForeignKeyTriggerName(
					table.name,
					foreignKey.name,
					operation,
				),
				kind: "the MySQL foreign-key emulation trigger",
				dialect: "mysql",
				limit: MYSQL_IDENTIFIER_LIMIT,
				source: `${table.name}.${foreignKey.name}.${operation}`,
			});
		}
	}

	for (const unique of table.uniques) {
		if (!unique.where) continue;
		out.push({
			name: mysqlPredicateColumnName(unique.name),
			kind: "the MySQL generated column emulating the partial unique index",
			dialect: "mysql",
			limit: MYSQL_IDENTIFIER_LIMIT,
			source: unique.name,
		});
	}

	for (const column of Object.values(table.columns)) {
		// Only MySQL needs the enum CHECK, and array-of-enum lowers to `json` there, leaving no enum column.
		if (column.type !== "enum" || column.array || !column.enumValues?.length) {
			continue;
		}
		out.push({
			name: mysqlEnumCheckName(table.name, column.name),
			kind: "the MySQL CHECK re-stating the enum domain",
			dialect: "mysql",
			limit: MYSQL_IDENTIFIER_LIMIT,
			source: `${table.name}.${column.name}`,
		});
	}

	for (const column of Object.values(table.columns)) {
		if (
			!["uuid", "boolean", "timestamp", "timestamptz", "date"].includes(
				column.type,
			)
		) {
			continue;
		}
		for (const dialect of ["postgres", "mysql"] as const) {
			if (
				(column.type === "uuid" || column.type === "boolean") &&
				dialect === "postgres"
			) {
				continue;
			}
			out.push({
				name: portableDomainCheckName(table.name, column.name, column.type),
				kind: `the ${dialect} portable domain CHECK`,
				dialect,
				limit:
					dialect === "postgres"
						? IDENTIFIER_MAX_LENGTH
						: MYSQL_IDENTIFIER_LIMIT,
				source: `${table.name}.${column.name}`,
			});
		}
	}

	for (const column of Object.values(table.columns)) {
		if (!column.indexed) continue;
		for (const dialect of ["postgres", "mysql"] as const) {
			out.push({
				name: columnIndexName(table.name, column.name),
				kind: `the implicit index for .index() on ${dialect}`,
				dialect,
				limit:
					dialect === "postgres"
						? IDENTIFIER_MAX_LENGTH
						: MYSQL_IDENTIFIER_LIMIT,
				source: `${table.name}.${column.name}`,
			});
		}
	}

	return out;
};

export const derivedNamesForSchema = (
	tables: readonly TableIR[],
): { table: TableIR; derived: DerivedName }[] =>
	tables.flatMap((table) =>
		derivedNamesForTable(table).map((derived) => ({ table, derived })),
	);

/** Refuses derived names that exceed their target's limit or collide with each other. */
export const validateDerivedNames = (
	tables: TableIR[],
	issues: SchemaIssue[],
): void => {
	const all = derivedNamesForSchema(tables);

	for (const { table, derived } of all) {
		const length =
			derived.dialect === "postgres"
				? utf8ByteLength(derived.name)
				: derived.name.length;
		if (length <= derived.limit) continue;
		issues.push({
			level: "error",
			code: "derived_identifier_too_long",
			message:
				`${derived.kind} for "${table.name}" is "${derived.name}" (${length} ` +
				`${derived.dialect === "postgres" ? "bytes" : "characters"}), over ` +
				`${derived.dialect}'s limit of ${derived.limit}. ` +
				`${
					derived.dialect === "postgres"
						? "PostgreSQL truncates silently, so the object would be created under a name nobody wrote and could merge with another"
						: "MySQL rejects it (error 1059)"
				}. ` +
				`The name is derived from "${derived.source}" — shorten it by at least ` +
				`${length - derived.limit} character(s).` +
				(derived.rule ? ` ${derived.rule}` : ""),
			table: table.name,
		});
	}

	const seen = new Map<
		string,
		{ table: string; name: string; source: string }
	>();
	for (const { table, derived } of all) {
		const stored = derived.name.slice(0, derived.limit);
		const key = `${derived.dialect}:${stored}`;
		const previous = seen.get(key);
		if (
			previous &&
			(previous.name !== derived.name ||
				previous.table !== table.name ||
				previous.source !== derived.source)
		) {
			issues.push({
				level: "error",
				code: "duplicate_derived_identifier",
				message:
					`${derived.kind} for "${table.name}" derives "${derived.name}", which ` +
					`collides with "${previous.name}" (from "${previous.table}") once ` +
					`${derived.dialect} reduces both to "${stored}". The two objects would ` +
					`become one, and on PostgreSQL the second definition silently replaces ` +
					`the first. Rename one of the sources.`,
				table: table.name,
			});
			continue;
		}
		if (!previous) {
			seen.set(key, {
				table: table.name,
				name: derived.name,
				source: derived.source,
			});
		}
	}
};
