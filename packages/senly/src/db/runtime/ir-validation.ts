import { DrizzleAdapterError } from "@senly/errors";

import type { ColumnIR, SchemaIR } from "./drizzle-ir";

const KNOWN_COLUMN_TYPES = new Set<ColumnIR["type"]>([
	"uuid",
	"string",
	"text",
	"boolean",
	"integer",
	"bigint",
	"decimal",
	"float",
	"timestamp",
	"timestamptz",
	"date",
	"json",
	"enum",
]);

export const validateIR = (ir: SchemaIR): void => {
	const tableNames = new Set(Object.values(ir.tables).map((t) => t.tableName));

	for (const table of Object.values(ir.tables)) {
		if (!table.tableName) {
			throw new DrizzleAdapterError(
				"IR_MISSING_TABLE_NAME",
				"A table in the IR has no name.",
			);
		}
		for (const col of table.columns) {
			if (!KNOWN_COLUMN_TYPES.has(col.type)) {
				throw new DrizzleAdapterError(
					"IR_UNKNOWN_COLUMN_TYPE",
					`Column "${col.name}" in table "${table.tableName}" has unknown type "${col.type}".`,
				);
			}
			if (
				col.type === "decimal" &&
				(col.precision === null || col.scale === null)
			) {
				throw new DrizzleAdapterError(
					"IR_MISSING_DECIMAL_PRECISION",
					`Decimal column "${col.name}" in table "${table.tableName}" is missing precision or scale.`,
				);
			}
			if (
				col.type === "enum" &&
				(!col.enumValues || col.enumValues.length === 0)
			) {
				throw new DrizzleAdapterError(
					"IR_MISSING_ENUM_VALUES",
					`Enum column "${col.name}" in table "${table.tableName}" has no values.`,
				);
			}
			if (col.type === "string" && col.length === null) {
				throw new DrizzleAdapterError(
					"IR_MISSING_STRING_LENGTH",
					`String column "${col.name}" in table "${table.tableName}" is missing length.`,
				);
			}
			if (col.references && !tableNames.has(col.references.table)) {
				throw new DrizzleAdapterError(
					"IR_FK_UNKNOWN_TABLE",
					`Column "${col.name}" in table "${table.tableName}" references unknown table "${col.references.table}".`,
				);
			}
		}
	}
};
