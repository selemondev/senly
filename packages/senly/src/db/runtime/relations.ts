import type { Relation, Relations, Table } from "drizzle-orm";
import { getTableColumns, relations } from "drizzle-orm";

import type { SchemaIR } from "./drizzle-ir";
import { toCamelIdentifier } from "./identifier";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
	? Omit<T, K>
	: never;

type PlannedRelation =
	| {
			key: string;
			kind: "one";
			targetPhysical: string;
			fieldColumn: string;
			referenceColumn: string;
			relationName: string;
	  }
	| {
			key: string;
			kind: "many";
			targetPhysical: string;
			relationName: string;
	  };

const required = <K, V>(map: Map<K, V>, key: K, what: string): V => {
	const value = map.get(key);
	if (value === undefined) {
		throw new Error(`Missing ${what} for "${String(key)}"`);
	}
	return value;
};

const stripIdSuffix = (value: string): string => {
	const stripped = value.replace(/Id$/, "");
	return stripped.length > 0 ? stripped : value;
};

const uniqueKey = (base: string, used: Set<string>): string => {
	let candidate = base;
	let n = 2;
	while (used.has(candidate)) candidate = `${base}${n++}`;
	used.add(candidate);
	return candidate;
};

const planRelations = (
	ir: SchemaIR,
	propsByTable: Map<string, Map<string, string>>,
): Map<string, PlannedRelation[]> => {
	const plan = new Map<string, PlannedRelation[]>();
	const usedKeys = new Map<string, Set<string>>();
	const add = (
		tablePhysical: string,
		relation: DistributiveOmit<PlannedRelation, "key">,
		baseKey: string,
	): void => {
		let bucket = plan.get(tablePhysical);
		if (!bucket) {
			bucket = [];
			plan.set(tablePhysical, bucket);
		}
		let used = usedKeys.get(tablePhysical);
		if (!used) {
			used = new Set();
			usedKeys.set(tablePhysical, used);
		}
		const key = uniqueKey(baseKey, used);
		bucket.push({ key, ...relation });
	};

	for (const table of Object.values(ir.tables)) {
		const props = required(propsByTable, table.tableName, "column props");
		for (const col of table.columns) {
			const ref = col.references;
			if (!ref) continue;
			const sourceProp = props.get(col.name) ?? toCamelIdentifier(col.name);
			const relationName = `${table.tableName}_${sourceProp}`;

			add(
				table.tableName,
				{
					kind: "one",
					targetPhysical: ref.table,
					fieldColumn: col.name,
					referenceColumn: ref.column,
					relationName,
				},
				stripIdSuffix(sourceProp),
			);

			add(
				ref.table,
				{ kind: "many", targetPhysical: table.tableName, relationName },
				`${toCamelIdentifier(table.tableName)}s`,
			);
		}
	}
	return plan;
};

export const compileRelations = (
	ir: SchemaIR,
	tables: Record<string, Table>,
	exportNames: Map<string, string>,
	propsByTable: Map<string, Map<string, string>>,
): Record<string, Relations> => {
	const plan = planRelations(ir, propsByTable);
	const relationEntries: Array<[string, Relations]> = [];

	for (const [tablePhysical, planned] of plan) {
		const exportName = required(exportNames, tablePhysical, "export name");
		const tableObj = tables[exportName];
		if (!tableObj) {
			throw new Error(`Missing table for "${exportName}"`);
		}
		const sourceColumns = getTableColumns(tableObj);
		const tableRelations = relations(tableObj, ({ one, many }) => {
			const entries: Array<[string, Relation]> = [];
			for (const rel of planned) {
				const targetExportName = required(
					exportNames,
					rel.targetPhysical,
					"export name",
				);
				const targetObj = tables[targetExportName];
				if (!targetObj) {
					throw new Error(`Missing table for "${targetExportName}"`);
				}
				if (rel.kind === "one") {
					const sourceProp = required(
						required(propsByTable, tablePhysical, "column props"),
						rel.fieldColumn,
						"source prop",
					);
					const targetProp = required(
						required(propsByTable, rel.targetPhysical, "column props"),
						rel.referenceColumn,
						"target prop",
					);
					const sourceCol = sourceColumns[sourceProp];
					const targetCol = getTableColumns(targetObj)[targetProp];
					if (!sourceCol || !targetCol) {
						throw new Error(
							`Missing relation column for "${tablePhysical}.${rel.fieldColumn}" -> "${rel.targetPhysical}.${rel.referenceColumn}"`,
						);
					}
					entries.push([
						rel.key,
						one(targetObj, {
							fields: [sourceCol],
							references: [targetCol],
							relationName: rel.relationName,
						}),
					]);
				} else {
					entries.push([
						rel.key,
						many(targetObj, { relationName: rel.relationName }),
					]);
				}
			}
			return Object.fromEntries(entries);
		});
		relationEntries.push([`${exportName}Relations`, tableRelations]);
	}
	return Object.fromEntries(relationEntries);
};

export const generateRelationsSource = (
	ir: SchemaIR,
	exportNames: Map<string, string>,
	propsByTable: Map<string, Map<string, string>>,
): string => {
	const plan = planRelations(ir, propsByTable);
	if (plan.size === 0) return "";

	const blocks: string[] = [];
	for (const table of Object.values(ir.tables)) {
		const planned = plan.get(table.tableName);
		if (!planned || planned.length === 0) continue;
		const exportName = required(exportNames, table.tableName, "export name");
		const lines = planned.map((rel) => {
			const targetExport = required(
				exportNames,
				rel.targetPhysical,
				"export name",
			);
			if (rel.kind === "one") {
				const sourceProp = required(
					required(propsByTable, table.tableName, "column props"),
					rel.fieldColumn,
					"source prop",
				);
				const targetProp = required(
					required(propsByTable, rel.targetPhysical, "column props"),
					rel.referenceColumn,
					"target prop",
				);
				return `  ${rel.key}: one(${targetExport}, { fields: [${exportName}.${sourceProp}], references: [${targetExport}.${targetProp}], relationName: ${JSON.stringify(rel.relationName)} }),`;
			}
			return `  ${rel.key}: many(${targetExport}, { relationName: ${JSON.stringify(rel.relationName)} }),`;
		});
		blocks.push(
			`export const ${exportName}Relations = relations(${exportName}, ({ one, many }) => ({\n${lines.join("\n")}\n}))`,
		);
	}
	return blocks.join("\n\n");
};
