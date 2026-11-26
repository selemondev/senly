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

const canonicalField = (
	table: TableIR,
	propertyName: string,
	column: ColumnIR,
	legacy: DBFieldAttribute | undefined,
): DBFieldAttribute => ({
	...legacy,
	type: fieldType(column),
	fieldName: column.name,
	required: !column.nullable,
	input:
		legacy?.input ??
		!(column.generated || column.default?.kind === "now" || column.onUpdate),
	returned: legacy?.returned ?? true,
	defaultValue: defaultValue(column),
	onUpdate: column.onUpdate ? () => realClock.now() : undefined,
	references: referenceFor(table, propertyName),
	unique: column.unique || undefined,
	bigint: column.type === "bigint" || column.type === "id" || undefined,
	index: column.indexed || undefined,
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
	["event_object_sequences", new Set(["object_id"])],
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

const singularModelName = (name: string): string =>
	name.endsWith("ies")
		? `${name.slice(0, -3)}y`
		: name.endsWith("s")
			? name.slice(0, -1)
			: name;

const inferredRelationTarget = (
	table: TableIR,
	relation: NonNullable<SenlyDBSchema[string]["relations"]>[string],
	legacySchema: SenlyDBSchema,
): string | undefined => {
	const direct = canonicalTableByName.has(relation.model)
		? relation.model
		: legacySchema[relation.model]?.modelName;
	if (direct) return direct;

	const alias = [...canonicalTableByName.keys()].find(
		(candidate) =>
			singularModelName(candidate) === singularModelName(relation.model),
	);
	if (alias) return alias;

	if (relation.kind === "one") {
		return table.foreignKeys.find((foreignKey) =>
			foreignKey.columns.some(
				(column) => column.propertyName === relation.foreignKey,
			),
		)?.references.table;
	}

	const candidates = canonicalTables.filter((candidate) =>
		candidate.foreignKeys.some(
			(foreignKey) =>
				foreignKey.references.table === table.name &&
				foreignKey.columns.some(
					(column) => column.propertyName === relation.foreignKey,
				),
		),
	);
	return candidates.length === 1 ? candidates[0]?.name : undefined;
};

const canonicalRelations = (
	table: TableIR,
	legacySchema: SenlyDBSchema,
	relations: SenlyDBSchema[string]["relations"] | undefined,
): SenlyDBSchema[string]["relations"] | undefined => {
	if (!relations) return undefined;

	const entries = Object.entries(relations).flatMap(([name, relation]) => {
		const targetModel = inferredRelationTarget(table, relation, legacySchema);
		if (!targetModel) return [];

		const targetTable = canonicalTableByName.get(targetModel);
		const matchesForeignKey =
			relation.kind === "one"
				? table.foreignKeys.some(
						(foreignKey) =>
							foreignKey.references.table === targetModel &&
							foreignKey.columns.some(
								(column) => column.propertyName === relation.foreignKey,
							),
					)
				: targetTable?.foreignKeys.some(
						(foreignKey) =>
							foreignKey.references.table === table.name &&
							foreignKey.columns.some(
								(column) => column.propertyName === relation.foreignKey,
							),
					);
		if (!matchesForeignKey) return [];

		return [[name, { ...relation, model: targetModel }] as const];
	});

	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};

export const mergeCanonicalTableMetadata = (
	legacySchema: SenlyDBSchema,
): SenlyDBSchema => {
	const legacyByModelName = new Map(
		Object.entries(legacySchema).map(([key, table]) => [
			table.modelName,
			{ key, table },
		]),
	);
	const result: SenlyDBSchema = {};

	for (const table of canonicalTables) {
		const legacy = legacyByModelName.get(table.name);
		const fields = Object.fromEntries(
			Object.entries(table.columns).map(([propertyName, column]) => [
				propertyName,
				canonicalField(
					table,
					propertyName,
					column,
					legacy?.table.fields[propertyName],
				),
			]),
		);
		const relations = canonicalRelations(
			table,
			legacySchema,
			legacy?.table.relations,
		);
		result[legacy?.key ?? table.name] = {
			modelName: table.name,
			fields,
			order: legacy?.table.order ?? 1,
			constraints: canonicalConstraints(table),
			...(relations ? { relations } : {}),
		};
	}

	return result;
};
