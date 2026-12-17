// MySQL runs with NO_BACKSLASH_ESCAPES, so both dialects double quotes and a backslash stays literal.
import type { Dialect } from "../ir.js";
import { isPortableSqlText } from "../patterns.js";
export function assertDialect(value: unknown): asserts value is Dialect {
	if (value !== "postgres" && value !== "mysql") {
		throw new Error(
			`invalid_dialect: expected "postgres" or "mysql", received ${JSON.stringify(value)}`,
		);
	}
}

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

const isNumber = (value: string | number | bigint): value is number =>
	Object.prototype.toString.call(value) === "[object Number]";

const isBigInt = (value: string | number | bigint): value is bigint =>
	Object.prototype.toString.call(value) === "[object BigInt]";

/** Booleans render as `true`/`false`, which MySQL accepts as aliases for 1/0. */
export const scalarLiteral = (
	dialect: Dialect,
	value: string | number | bigint | boolean | null,
): string => {
	if (value === null) return "NULL";
	if (value === true || value === false) return value ? "true" : "false";
	if (isNumber(value)) {
		if (!Number.isFinite(value)) {
			throw new Error("non_finite_sql_literal");
		}
		return String(value);
	}
	if (isBigInt(value)) {
		return String(value);
	}
	return stringLiteral(dialect, value);
};
