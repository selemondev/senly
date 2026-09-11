import { relations } from "drizzle-orm";

import type { SchemaIR } from "./drizzle-ir";
import { toCamelIdentifier } from "./identifier";

// Omit that distributes across a union, so each member keeps its own keys
// (a plain `Omit<Union, K>` collapses to the members' common properties).
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
	? Omit<T, K>
	: never;

// One planned relation between two compiled tables. The forward ("one") side
// always carries the joining columns; the reverse ("many") side never does.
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

// Look up a value that is guaranteed present by construction; throw a clear
// error instead of silently producing `undefined` if that invariant is broken.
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

// Plan the forward (one) and reverse (many) relations implied by every
// single-column foreign key in the schema. A shared `relationName` pairs the two
// sides, which also lets multiple foreign keys between the same two tables coexist.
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

			// Forward side lives on the table holding the foreign key.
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

			// Reverse side lives on the referenced table.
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
	tables: Record<string, unknown>,
	exportNames: Map<string, string>,
	propsByTable: Map<string, Map<string, string>>,
): Record<string, unknown> => {
	const plan = planRelations(ir, propsByTable);
	const result: Record<string, unknown> = {};

	// STRUCTURAL: Drizzle's `relations` generics describe the exact relation map,
	// which the compiler builds dynamically from the IR, so the `one`/`many`
	// helpers it hands the callback have no statically known shape here.
	type RelationHelpers = {
		one: (...args: unknown[]) => unknown;
		many: (...args: unknown[]) => unknown;
	};
	// STRUCTURAL: that same dynamic map makes `relations`' own overloads
	// uncallable, so this view names the call without claiming its types.
	const makeRelations = relations as unknown as (
		table: unknown,
		callback: (helpers: RelationHelpers) => Record<string, unknown>,
	) => unknown;

	for (const [tablePhysical, planned] of plan) {
		const exportName = required(exportNames, tablePhysical, "export name");
		const tableObj = tables[exportName];
		result[`${exportName}Relations`] = makeRelations(
			tableObj,
			({ one, many }) => {
				const obj: Record<string, unknown> = {};
				for (const rel of planned) {
					const targetObj = tables[
						required(exportNames, rel.targetPhysical, "export name")
					] as Record<string, unknown>;
					if (rel.kind === "one") {
						const sourceObj = tables[exportName] as Record<string, unknown>;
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
						obj[rel.key] = one(targetObj, {
							fields: [sourceObj[sourceProp]],
							references: [targetObj[targetProp]],
							relationName: rel.relationName,
						});
					} else {
						obj[rel.key] = many(targetObj, { relationName: rel.relationName });
					}
				}
				return obj;
			},
		);
	}
	return result;
};

export const generateRelationsSource = (
	ir: SchemaIR,
	exportNames: Map<string, string>,
	propsByTable: Map<string, Map<string, string>>,
): string => {
	const plan = planRelations(ir, propsByTable);
	if (plan.size === 0) return "";

	const blocks: string[] = [];
	// Emit in table declaration order for stable output.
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
