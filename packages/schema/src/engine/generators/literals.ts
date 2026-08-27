/**
 * Turns a value into a SQL literal.
 *
 * Generated artifacts establish the parser, character-set, timezone, strict
 * write, and collation settings they rely on. MySQL runs with
 * `NO_BACKSLASH_ESCAPES`, so both dialects use SQL-standard quote doubling and
 * a backslash always denotes a backslash in authored data.
 */
import type { Dialect } from "@/engine/ir";
import { isPortableSqlText } from "@/engine/patterns";
export const assertDialect = (value: unknown): void => {
	if (value !== "postgres" && value !== "mysql") {
		throw new Error(
			`invalid_dialect: expected "postgres" or "mysql", received ${JSON.stringify(value)}`,
		);
	}
};

/** A SQL string literal within the portable UTF-8 text domain. */
export const stringLiteral = (_dialect: Dialect, value: string): string => {
	if (!isPortableSqlText(value)) {
		throw new Error(
			"invalid_sql_text: SQL text cannot contain NUL or malformed Unicode.",
		);
	}
	return `'${value.replaceAll("'", "''")}'`;
};

export const requiredSessionSQL = (dialect: Dialect): string[] =>
	dialect === "postgres"
		? [
				"set standard_conforming_strings = on;",
				"set timezone = 'UTC';",
				"set datestyle = 'ISO, YMD';",
			]
		: [
				"set names utf8mb4 collate utf8mb4_0900_bin;",
				"set session time_zone = '+00:00';",
				"set session explicit_defaults_for_timestamp = on;",
				"set session sql_mode = 'STRICT_ALL_TABLES,NO_ZERO_DATE,NO_ZERO_IN_DATE,NO_BACKSLASH_ESCAPES,NO_AUTO_VALUE_ON_ZERO,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION';",
			];

/**
 * A scalar rendered as a SQL literal.
 *
 * Booleans render as `true`/`false`, which both targets accept (MySQL treats
 * them as aliases for 1/0). Numbers and bigints render bare. Everything else is
 * a string literal, escaped for the dialect.
 */
export const scalarLiteral = (
	dialect: Dialect,
	value: string | number | bigint | boolean | null,
): string => {
	if (value === null) return "NULL";
	if (typeof value === "boolean") return value ? "true" : "false";
	if (typeof value === "number") {
		if (!Number.isFinite(value)) {
			throw new Error("non_finite_sql_literal");
		}
		return String(value);
	}
	if (typeof value === "bigint") {
		return String(value);
	}
	return stringLiteral(dialect, value);
};
