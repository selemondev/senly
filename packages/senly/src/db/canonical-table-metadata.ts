import type { ColumnIR, TableIR } from "@senly/schema/engine";
import { renderExpression } from "@senly/schema/engine";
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
			return [...(column.enumValues ?? [])] as DBFieldType;
		default:
			return "string";
	}
};

const defaultValue = (column: ColumnIR): DBPrimitive | (() => DBPrimitive) => {
	if (column.generated?.kind === "uuidv7") return uuidv7;
	if (column.default?.kind === "now") return () => realClock.now();
	if (column.default?.kind === "json") {
		return column.default.value as DBPrimitive;
	}
	if (column.default?.kind === "literal") {
		return typeof column.default.value === "bigint"
			? Number(column.default.value)
			: column.default.value;
	}
	return undefined;
};

const referenceFor = (
	table: TableIR,
	propertyName: string,
): DBFieldAttribute["references"] => {
	const foreignKey = table.foreignKeys.find(
		(candidate) =>
			candidate.columns.length === 1 &&
			candidate.columns[0]?.propertyName === propertyName,
	);
	if (!foreignKey) return undefined;

	const onDelete = foreignKey.onDelete?.replace("_", " ") as
		| NonNullable<DBFieldAttribute["references"]>["onDelete"]
		| undefined;

	return {
		model: foreignKey.references.table,
		field: foreignKey.references.columns[0] ?? "id",
		...(onDelete ? { onDelete } : {}),
	};
};

type Relation = NonNullable<SenlyDBSchema[string]["relations"]>[string];

export type TableOverride = {
	key?: string;
	order?: number;
	relations?: Record<string, Relation>;
	readOnly?: readonly string[];
	sortable?: readonly string[];
};

const canonicalField = (
	table: TableIR,
	propertyName: string,
	column: ColumnIR,
	override: TableOverride | undefined,
): DBFieldAttribute => ({
	type: fieldType(column),
	fieldName: column.name,
	required: !column.nullable,
	input: !(
		column.generated ||
		column.default?.kind === "now" ||
		column.onUpdate ||
		override?.readOnly?.includes(propertyName)
	),
	returned: true,
	defaultValue: defaultValue(column),
	onUpdate: column.onUpdate ? () => realClock.now() : undefined,
	references: referenceFor(table, propertyName),
	unique: column.unique || undefined,
	bigint: column.type === "bigint" || column.type === "id" || undefined,
	index: column.indexed || undefined,
	sortable: override?.sortable?.includes(propertyName) || undefined,
});

const portableWhere = (table: TableIR, name: string): string | undefined => {
	const constraint = [...table.indexes, ...table.uniques].find(
		(candidate) => candidate.name === name,
	);
	if (!constraint?.where) return undefined;

	return renderExpression("postgres", constraint.where).replace(
		/"([^"]+)"/g,
		"$1",
	);
};

const canonicalConstraints = (
	table: TableIR,
): NonNullable<SenlyDBSchema[string]["constraints"]> | undefined => {
	const indexes = [
		...table.indexes.map((index) => ({
			name: index.name,
			fields: index.columns.flatMap((column) =>
				column.propertyName ? [column.propertyName] : [],
			),
			where: portableWhere(table, index.name),
		})),
		...table.uniques.map((unique) => ({
			name: unique.name,
			unique: true,
			fields: unique.columns.flatMap((column) =>
				column.propertyName ? [column.propertyName] : [],
			),
			where: portableWhere(table, unique.name),
		})),
	];

	return indexes.length > 0 ? { indexes } : undefined;
};

const canonicalTableByName = new Map(
	canonicalTables.map((table) => [table.name, table]),
);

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

const matchesForeignKey = (table: TableIR, relation: Relation): boolean => {
	const [owner, target] =
		relation.kind === "one"
			? [table, relation.model]
			: [canonicalTableByName.get(relation.model), table.name];
	return (
		owner?.foreignKeys.some(
			(foreignKey) =>
				foreignKey.references.table === target &&
				foreignKey.columns.some(
					(column) => column.propertyName === relation.foreignKey,
				),
		) ?? false
	);
};

const assertOverrideMatchesRegistry = (
	name: string,
	override: TableOverride,
): void => {
	const table = canonicalTableByName.get(name);
	if (!table) {
		throw new Error(
			`Table metadata names ${name}, which the schema registry does not have`,
		);
	}
	for (const field of [
		...(override.readOnly ?? []),
		...(override.sortable ?? []),
	]) {
		if (!(field in table.columns)) {
			throw new Error(
				`Table metadata for ${name} names ${field}, which the table does not have`,
			);
		}
	}
	for (const [relationName, relation] of Object.entries(
		override.relations ?? {},
	)) {
		if (!matchesForeignKey(table, relation)) {
			throw new Error(
				`Relation ${name}.${relationName} has no foreign key on ${relation.foreignKey} between ${name} and ${relation.model}`,
			);
		}
	}
};

export const generateTableMetadata = (
	overrides: Readonly<Record<string, TableOverride>>,
): SenlyDBSchema => {
	for (const [name, override] of Object.entries(overrides)) {
		assertOverrideMatchesRegistry(name, override);
	}

	const result: SenlyDBSchema = {};
	for (const table of canonicalTables) {
		const override = overrides[table.name];
		const fields = Object.fromEntries(
			Object.entries(table.columns).map(([propertyName, column]) => [
				propertyName,
				canonicalField(table, propertyName, column, override),
			]),
		);
		const metadata: SenlyDBSchema[string] = {
			modelName: table.name,
			fields,
			order: override?.order ?? 1,
			constraints: canonicalConstraints(table),
		};
		if (override?.relations) metadata.relations = override.relations;
		result[override?.key ?? table.name] = metadata;
	}

	return result;
};
