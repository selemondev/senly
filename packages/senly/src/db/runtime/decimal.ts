import { DrizzleAdapterError } from "@senly/errors";
import * as mysql from "drizzle-orm/mysql-core";
import * as pg from "drizzle-orm/pg-core";

type DecimalConfig = { precision: number; scale: number };

const decimalFromDriver =
	(table: string, column: string) =>
	(value: unknown): string => {
		if (typeof value === "string") return value;
		throw new DrizzleAdapterError(
			"DECIMAL_NOT_STRING",
			`${table}.${column} arrived as ${value === null ? "null" : typeof value}; decimal columns must reach Senly as strings. Remove any custom pg NUMERIC (type 1700) parser and the mysql2 \`decimalNumbers\` option.`,
		);
	};

export const pgStringNumeric = (
	table: string,
	column: string,
	{ precision, scale }: DecimalConfig,
) =>
	pg.customType<{ data: string; driverData: unknown }>({
		dataType: () => `numeric(${precision}, ${scale})`,
		fromDriver: decimalFromDriver(table, column),
	})(column);

export const mysqlStringDecimal = (
	table: string,
	column: string,
	{ precision, scale }: DecimalConfig,
) =>
	mysql.customType<{ data: string; driverData: unknown }>({
		dataType: () => `decimal(${precision},${scale})`,
		fromDriver: decimalFromDriver(table, column),
	})(column);
