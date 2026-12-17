import { DrizzleAdapterError } from "@senly/errors";
import type { Dialect } from "@senly/schema/engine";
import * as mysql from "drizzle-orm/mysql-core";
import * as pg from "drizzle-orm/pg-core";
import * as z from "zod";

type DecimalConfig = { precision: number; scale: number };

export const DECIMAL_GUIDANCE =
	"decimal columns must reach Senly as strings. Remove any custom pg NUMERIC (type 1700) parser and the mysql2 `decimalNumbers` option.";

export const decimalDataType = (
	dialect: Dialect,
	{ precision, scale }: DecimalConfig,
): string =>
	dialect === "postgres"
		? `numeric(${precision}, ${scale})`
		: `decimal(${precision},${scale})`;

// STRUCTURAL: classifies an unexpected driver value for a diagnostic error message when a decimal column is not a string.
const describeDriverValueType = (value: unknown): string => {
	if (value === null) return "null";
	if (value === undefined) return "undefined";
	if (value instanceof Function) return "function";
	switch (Object.prototype.toString.call(value)) {
		case "[object Number]":
			return "number";
		case "[object Boolean]":
			return "boolean";
		case "[object BigInt]":
			return "bigint";
		case "[object Symbol]":
			return "symbol";
		default:
			return "object";
	}
};

const decimalFromDriver =
	(table: string, column: string) =>
	(value: unknown): string => {
		const parsed = z.string().safeParse(value);
		if (parsed.success) return parsed.data;
		throw new DrizzleAdapterError(
			"DECIMAL_NOT_STRING",
			`${table}.${column} arrived as ${describeDriverValueType(value)}; ${DECIMAL_GUIDANCE}`,
		);
	};

export const pgStringNumeric = (
	table: string,
	column: string,
	config: DecimalConfig,
) =>
	pg.customType<{ data: string; driverData: unknown }>({
		dataType: () => decimalDataType("postgres", config),
		fromDriver: decimalFromDriver(table, column),
	})(column);

export const mysqlStringDecimal = (
	table: string,
	column: string,
	config: DecimalConfig,
) =>
	mysql.customType<{ data: string; driverData: unknown }>({
		dataType: () => decimalDataType("mysql", config),
		fromDriver: decimalFromDriver(table, column),
	})(column);

export const DECIMAL_COLUMN_SOURCE = `const senlyDecimal = (table: string, column: string, dataType: string) =>
  customType<{ data: string; driverData: unknown }>({
    dataType: () => dataType,
    fromDriver: (value) => {
      if (typeof value === "string") return value
      throw Object.assign(
        new Error(\`DECIMAL_NOT_STRING: \${table}.\${column} arrived as \${value === null ? "null" : typeof value}; ${DECIMAL_GUIDANCE.replaceAll("`", "\\`")}\`),
        { name: "DrizzleAdapterError", code: "DECIMAL_NOT_STRING" },
      )
    },
  })(column)`;
