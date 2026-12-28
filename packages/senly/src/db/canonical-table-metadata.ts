import type { ColumnIR } from "@senly/schema/engine";
import { uuidv7 } from "uuidv7";

import { realClock } from "@/core/context/clock";
import {
	compileSenlySchemaAtVersion,
	TABLE_VERSION_LAYERS,
} from "@/core/schema-registry";
import type {
	DBFieldAttribute,
	DBFieldType,
	DBPrimitive,
	SenlyDBSchema,
} from "@/core/types/db/db.interface";

const latestTableVersion = TABLE_VERSION_LAYERS.at(-1)?.manifest.version;
if (!latestTableVersion) {
	throw new Error("Senly has no registered table-schema version");
}

const canonicalTables = compileSenlySchemaAtVersion(latestTableVersion).tables;

const fieldType = (column: ColumnIR): DBFieldType => {
	if (column.array) {
		return `${["integer", "bigint", "id", "decimal"].includes(column.array.elementType) ? "number" : "string"}[]`;
	}

	switch (column.type) {
		case "uuid":
			return "uuid";
		case "integer":
		case "bigint":
		case "id":
			return "number";
		case "boolean":
			return "boolean";
		case "timestamp":
		case "timestamptz":
		case "date":
			return "date";
		case "json":
			return "json";
		case "enum":
			// SAFETY: enumValues are string literals matching DBFieldType's enum array variant.
			return [...(column.enumValues ?? [])] as DBFieldType;
		default:
			return "string";
	}
};

const isBigInt = (
	value: string | number | boolean | bigint | null,
): value is bigint =>
	Object.prototype.toString.call(value) === "[object BigInt]";

const defaultValue = (column: ColumnIR): DBPrimitive | (() => DBPrimitive) => {
	if (column.generated?.kind === "uuidv7") return uuidv7;
	if (column.default?.kind === "now") return () => realClock.now();
	if (column.default?.kind === "json") {
		// SAFETY: JSON default values from ColumnIR are JSON-serializable values assignable to DBPrimitive.
		return column.default.value as DBPrimitive;
	}
	if (column.default?.kind === "literal") {
		return isBigInt(column.default.value)
			? Number(column.default.value)
			: column.default.value;
	}
	return undefined;
};

const canonicalTableNames: ReadonlySet<string> = new Set(
	canonicalTables.map((table) => table.name),
);

const primaryIdTables = new Set(
	canonicalTables
		.filter((table) => table.columns.id?.primaryKey)
		.map((table) => table.name),
);
export const hasPrimaryId = (table: string): boolean =>
	primaryIdTables.has(table);

const numericIdTables: ReadonlySet<string> = new Set(
	canonicalTables.flatMap((table) => {
		const id = table.columns.id;
		return id && fieldType(id) === "number" ? [table.name] : [];
	}),
);

export const hasNumericId = (table: string): boolean =>
	numericIdTables.has(table);

const prefixedIdFieldsByTable = new Map<string, ReadonlySet<string>>(
	canonicalTables.map((table) => {
		const fields = new Set<string>();
		for (const [propertyName, column] of Object.entries(table.columns)) {
			const referencesNumericId = table.foreignKeys.some(
				(foreignKey) =>
					numericIdTables.has(foreignKey.references.table) &&
					foreignKey.columns.some(
						(foreignColumn) => foreignColumn.propertyName === propertyName,
					),
			);
			const holdsSenlyId =
				!column.array &&
				(column.type === "uuid" ||
					referencesNumericId ||
					(propertyName === "id" && numericIdTables.has(table.name)));
			if (!holdsSenlyId) continue;
			fields.add(propertyName);
			fields.add(column.name);
		}
		return [table.name, fields];
	}),
);

const SENLY_IDS_IN_TEXT_COLUMNS: ReadonlyMap<
	string,
	ReadonlySet<string>
> = new Map([
	["events", new Set(["object_id"])],
	["audit_logs", new Set(["object_id"])],
	["ledger_entries", new Set(["source_id"])],
	["customers", new Set(["payment_method_id"])],
]);

export const holdsPrefixedId = (table: string, field: string): boolean => {
	const fields = prefixedIdFieldsByTable.get(table);
	if (!fields) return field === "id" || field.endsWith("_id");
	return (
		fields.has(field) ||
		(SENLY_IDS_IN_TEXT_COLUMNS.get(table)?.has(field) ?? false)
	);
};

const canonicalField = (column: ColumnIR): DBFieldAttribute => ({
	type: fieldType(column),
	fieldName: column.name,
	defaultValue: defaultValue(column),
	onUpdate: column.onUpdate ? () => realClock.now() : undefined,
	bigint: column.type === "bigint" || column.type === "id" || undefined,
});

export const generateTableMetadata = (
	modelKeys: Readonly<Record<string, string>>,
): SenlyDBSchema => {
	for (const name of Object.keys(modelKeys)) {
		if (!canonicalTableNames.has(name)) {
			throw new Error(
				`Table metadata names ${name}, which the schema registry does not have`,
			);
		}
	}

	const result: SenlyDBSchema = {};
	for (const table of canonicalTables) {
		result[modelKeys[table.name] ?? table.name] = {
			modelName: table.name,
			fields: Object.fromEntries(
				Object.entries(table.columns).map(([propertyName, column]) => [
					propertyName,
					canonicalField(column),
				]),
			),
		};
	}

	return result;
};
