/**
 * ## The rule
 *
 * A derived name must fit its target's limit **as written**. PostgreSQL
 * truncates at 63 bytes silently — "longer names can be written in commands,
 * but they will be truncated"
 * (https://www.postgresql.org/docs/current/sql-syntax-lexical.html) — so an
 * over-long derived name creates an object under a name nobody chose, and two
 * of them can quietly become one. MySQL's limit is 64 characters and it errors
 * (1059) (https://dev.mysql.com/doc/refman/8.4/en/identifier-length.html).
 *
 * This is the same standard `validateIdentifier` already applies to names an
 * author writes; the only reason derived names escaped it is that nothing was
 * looking at them.
 */

import type { SchemaIssue, TableIR } from "@/engine/ir";
import { utf8ByteLength } from "@/internal/utf8";
import { IDENTIFIER_MAX_LENGTH } from "./identifiers";

/** MySQL identifiers are capped at 64 characters. */
export const MYSQL_IDENTIFIER_LIMIT = 64;

/**
 * Sanitise a derived MySQL identifier.
 *
 * Kept as the single definition of what `sql.ts` used to call
 * `mysqlIdentifier`. It no longer truncates: truncation is the defect, so the
 * length is now a validated property rather than something quietly imposed.
 */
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

/**
 * FNV-1a, 32-bit, as 8 lowercase hex characters.
 *
 * Deterministic and dependency-free: `node:crypto` would make the engine
 * Node-only, and this is not a security boundary. It is not collision-PROOF and
 * does not need to be — `validateDerivedNames` below already refuses two
 * derived names that would become one, so a collision fails the compile
 * instead of silently merging two constraints.
 */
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

/**
 * MySQL CHECK constraint re-stating an enum column's domain.
 *
 * MySQL's native `ENUM` enforcement is `sql_mode`-dependent: under a relaxed
 * mode an out-of-list value is silently coerced to `''` rather than rejected.
 * The CHECK is not, so the two together hold the domain even against a session
 * that has turned strict mode off. See `renderMysqlEnumDomainChecks`.
 */
export const mysqlEnumCheckName = (table: string, column: string): string => {
	const natural = mysqlDerivedIdentifier(`senly_enum_${table}_${column}`);
	if (natural.length <= MYSQL_IDENTIFIER_LIMIT) return natural;
	// "." cannot appear in a sanitised identifier, so it is an unambiguous
	// separator: without it, table "a_b" column "c" and table "a" column "b_c"
	// would hash identically.
	return `senly_enum_${fnv1a(`${table}.${column}`)}`;
};

/** The implicit index a column's `.index()` produces. */
export const columnIndexName = (table: string, column: string): string =>
	`${table}_${column}_idx`;

export interface DerivedName {
	name: string;
	/** Human description used in the diagnostic. */
	kind: string;
	dialect: "postgres" | "mysql";
	limit: number;
	/** The authored identifier the name is derived FROM — what the author renames. */
	source: string;
	/**
	 * The rule an author can apply without doing the arithmetic, e.g. "a table
	 * declaring immutable() may be at most 42 characters". Set wherever the
	 * budget is a stable, documentable constraint on the public API rather than a
	 * one-off subtraction.
	 */
	rule?: string;
}

/**
 * The longest name a guard derives, and therefore the real limit on the name of
 * a table that declares one.
 *
 * `immutable()` and `undeletable()` also emit a PostgreSQL `BEFORE TRUNCATE`
 * trigger, whose `_truncate` suffix is the longest, so they cost 21 characters
 * against PostgreSQL's 63 — leaving 42. `freezeWhen()` emits no truncate
 * trigger (a statement-level event has no `OLD` to test), so it costs 19 and
 * leaves 44. Exported so the limit can be documented and tested as one number
 * rather than restated.
 */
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

/** The author-facing rule for a guarded table's name. */
const guardNameRule = (guard: {
	operations: readonly string[];
	predicate: { kind: string };
}): string =>
	`A table declaring ${guardHelper(guard)} may be at most ${guardedTableNameLimit(guard)} characters: ` +
	`the guard derives "${guardFunctionName("<table>")}" and its triggers, the longest of which adds ` +
	`${IDENTIFIER_MAX_LENGTH - guardedTableNameLimit(guard)} characters, and PostgreSQL truncates any identifier ` +
	`over ${IDENTIFIER_MAX_LENGTH} bytes silently ` +
	`(https://www.postgresql.org/docs/current/sql-syntax-lexical.html).`;

/** Every name the generators will derive for one table. */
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
				// The truncate trigger is PostgreSQL-only: MySQL has no statement-level
				// trigger to emit it as.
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
		// The enum-domain CHECK is MySQL-only: PostgreSQL's named enum type rejects
		// an out-of-list value itself, and has no session switch that turns that
		// off. An array-of-enum lowers to `json` on MySQL, so there is no enum
		// column to constrain.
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

/**
 * Refuse any derived name that would not survive its target intact, and any two
 * that would become one.
 */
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
