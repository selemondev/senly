// Relations compare the system against itself under a known transformation, catching wrong answers field checks miss.
// The live-database relations need a real server and live in `oracle/`.
import { generateSQL } from "@/engine/generators/sql";
import { generateTriggers } from "@/engine/generators/triggers";
import type { Dialect, PrintResult } from "@/engine/ir";
import type { SchemaSpec, TableSpec } from "@/harness/spec";
import { cloneSpec, materialize } from "@/harness/spec";

export interface RelationFailure {
	relation: string;
	message: string;
	detail?: string;
}

export const DIALECTS: readonly Dialect[] = ["postgres", "mysql"];

export type ArtifactKey = `sql:${Dialect}` | `triggers:${Dialect}`;
export type SchemaArtifacts = Record<ArtifactKey, string[]>;

const ARTIFACT_KEYS: readonly ArtifactKey[] = [
	"sql:postgres",
	"triggers:postgres",
	"sql:mysql",
	"triggers:mysql",
];

const emit = (spec: SchemaSpec, dialect: Dialect): PrintResult =>
	generateSQL({ dialect, schema: materialize(spec) });

const emitTriggers = (spec: SchemaSpec, dialect: Dialect): PrintResult =>
	generateTriggers({ dialect, schema: materialize(spec) });

export const artifacts = (spec: SchemaSpec): SchemaArtifacts => ({
	"sql:postgres": emit(spec, "postgres").sql,
	"triggers:postgres": emitTriggers(spec, "postgres").sql,
	"sql:mysql": emit(spec, "mysql").sql,
	"triggers:mysql": emitTriggers(spec, "mysql").sql,
});

export const checkDeterminism = (
	spec: SchemaSpec,
	runs = 3,
): RelationFailure[] => {
	const first = artifacts(spec);
	const failures: RelationFailure[] = [];
	for (let run = 1; run < runs; run += 1) {
		const again = artifacts(cloneSpec(spec));
		for (const key of ARTIFACT_KEYS) {
			const a = first[key].join("\n");
			const b = again[key].join("\n");
			if (a !== b) {
				failures.push({
					relation: "MET-000",
					message: `${key} is not byte-identical across runs`,
					detail: firstDifference(a, b),
				});
			}
		}
	}
	return failures;
};

const firstDifference = (a: string, b: string): string => {
	const left = a.split("\n");
	const right = b.split("\n");
	for (let line = 0; line < Math.max(left.length, right.length); line += 1) {
		if (left[line] !== right[line]) {
			return `line ${line + 1}:\n  A: ${left[line] ?? "<missing>"}\n  B: ${right[line] ?? "<missing>"}`;
		}
	}
	return "<no line differs>";
};

/** Permuting `tables` keeps the statement multiset; order still follows declaration order (`DET-005`). */
export const checkTableReordering = (spec: SchemaSpec): RelationFailure[] => {
	if (spec.tables.length < 2) return [];
	const reversed: SchemaSpec = { tables: [...spec.tables].reverse() };
	const before = artifacts(spec);
	let after: SchemaArtifacts;
	try {
		after = artifacts(reversed);
	} catch (error) {
		return [
			{
				relation: "MET-001",
				message: `reversing the table order changed compilation from success to failure`,
				detail: String(error),
			},
		];
	}
	const failures: RelationFailure[] = [];
	for (const key of ARTIFACT_KEYS) {
		const a = [...before[key]].sort();
		const b = [...after[key]].sort();
		if (a.join("\u0000") !== b.join("\u0000")) {
			const onlyA = a.filter((statement) => !b.includes(statement));
			const onlyB = b.filter((statement) => !a.includes(statement));
			failures.push({
				relation: "MET-001",
				message: `${key}: reordering tables changed the statement multiset`,
				detail: `only in original:\n${onlyA.slice(0, 3).join("\n")}\nonly in reordered:\n${onlyB.slice(0, 3).join("\n")}`,
			});
		}
	}
	return failures;
};

const renameTable = (
	spec: SchemaSpec,
	from: string,
	to: string,
): SchemaSpec => {
	const next = cloneSpec(spec);
	for (const table of next.tables) {
		if (table.key === from) {
			table.key = to;
			table.name = to;
		}
		for (const fk of table.foreignKeys) {
			if (fk.targetTable === from) fk.targetTable = to;
		}
	}
	return next;
};

/** Renaming a table changes output only by that substitution; same-length names keep truncation unchanged. */
export const checkConsistentRename = (spec: SchemaSpec): RelationFailure[] => {
	// Textual substitution only holds for names that aren't substrings of others and whose derived names don't truncate.
	// Hashed enum-check names aren't textual either, so those tables are skipped too.
	const enumCheckIsTextual = (table: TableSpec): boolean =>
		table.columns.every(
			(column) =>
				column.type !== "enum" ||
				column.array ||
				!column.enumValues?.length ||
				`senly_enum_${table.name}_${column.name}`.length <= 64,
		);
	const domainCheckIsTextual = (table: TableSpec): boolean =>
		table.columns.every(
			(column) =>
				![
					"uuid",
					"boolean",
					"string",
					"text",
					"timestamp",
					"timestamptz",
					"date",
				].includes(column.type),
		);
	const derivedFits = (table: TableSpec): boolean =>
		!table.guard &&
		table.name.length + 12 <= 63 &&
		enumCheckIsTextual(table) &&
		domainCheckIsTextual(table) &&
		spec.tables.every((other) =>
			other.foreignKeys.every((fk) => {
				// The trigger name derives from the physical column name, so measure that, not the property name.
				const property = fk.columns[0] ?? "";
				const physical =
					other.columns.find((column) => column.property === property)?.name ??
					property;
				return (
					fk.targetTable !== table.key ||
					`senly_fk_${other.name}_${physical}_del`.length <= 64
				);
			}),
		);
	const target = spec.tables.find(
		(candidate) =>
			derivedFits(candidate) &&
			spec.tables.every(
				(other) => other === candidate || !other.name.includes(candidate.name),
			),
	);
	if (!target) return [];
	const replacement =
		`${"q".repeat(Math.max(1, target.name.length - 2))}zz`.slice(
			0,
			target.name.length,
		);
	if (
		replacement === target.name ||
		spec.tables.some((table) => table.name === replacement)
	) {
		return [];
	}

	const before = artifacts(spec);
	let after: SchemaArtifacts;
	try {
		after = artifacts(renameTable(spec, target.key, replacement));
	} catch (error) {
		return [
			{
				relation: "MET-002",
				message: `renaming "${target.name}" to an equal-length name broke compilation`,
				detail: String(error),
			},
		];
	}

	const failures: RelationFailure[] = [];
	const substitute = (text: string): string =>
		text.split(target.name).join(replacement);
	for (const key of ARTIFACT_KEYS) {
		const expected = before[key].map(substitute).join("\n");
		const actual = after[key].join("\n");
		if (expected !== actual) {
			failures.push({
				relation: "MET-002",
				message: `${key}: renaming "${target.name}" → "${replacement}" changed more than the name`,
				detail: firstDifference(expected, actual),
			});
		}
	}
	return failures;
};

const unrelatedTable = (key: string): TableSpec => ({
	key,
	name: key,
	columns: [
		{ property: "id", name: "id", type: "id" },
		{ property: "label", name: "label", type: "string", length: 32 },
	],
	checks: [],
	indexes: [],
	uniques: [],
	foreignKeys: [],
});

/** Adding an unrelated table must leave every existing statement unchanged, or generator state leaks across tables. */
export const checkUnrelatedAddition = (spec: SchemaSpec): RelationFailure[] => {
	const key = "harness_unrelated_probe";
	if (spec.tables.some((table) => table.name === key)) return [];
	const extended: SchemaSpec = {
		tables: [...spec.tables, unrelatedTable(key)],
	};
	const before = artifacts(spec);
	let after: SchemaArtifacts;
	try {
		after = artifacts(extended);
	} catch (error) {
		return [
			{
				relation: "MET-003",
				message: "adding an unrelated table broke compilation",
				detail: String(error),
			},
		];
	}
	const failures: RelationFailure[] = [];
	for (const key2 of ARTIFACT_KEYS) {
		const original = before[key2];
		const extendedStatements = after[key2];
		const missing = original.filter(
			(statement) => !extendedStatements.includes(statement),
		);
		if (missing.length > 0) {
			failures.push({
				relation: "MET-003",
				message: `${key2}: adding an unrelated table changed ${missing.length} pre-existing statement(s)`,
				detail: missing.slice(0, 3).join("\n"),
			});
		}
	}
	return failures;
};

/** Regenerating from compiled IR must be byte-identical; a difference exposes IR mutation. */
export const checkGeneratorIdempotence = (
	spec: SchemaSpec,
): RelationFailure[] => {
	const failures: RelationFailure[] = [];
	const schema = materialize(spec);
	for (const dialect of DIALECTS) {
		const first = generateSQL({ dialect, schema }).sql.join("\n");
		const second = generateSQL({ dialect, schema }).sql.join("\n");
		if (first !== second) {
			failures.push({
				relation: "MET-007",
				message: `generateSQL(${dialect}) is not idempotent over one SchemaIR — the first pass mutated it`,
				detail: firstDifference(first, second),
			});
		}
		const firstTriggers = generateTriggers({ dialect, schema }).sql.join("\n");
		const secondTriggers = generateTriggers({ dialect, schema }).sql.join("\n");
		if (firstTriggers !== secondTriggers) {
			failures.push({
				relation: "MET-007",
				message: `generateTriggers(${dialect}) is not idempotent over one SchemaIR`,
				detail: firstDifference(firstTriggers, secondTriggers),
			});
		}
	}
	return failures;
};

export const checkRelations = (spec: SchemaSpec): RelationFailure[] => [
	...checkDeterminism(spec),
	...checkTableReordering(spec),
	...checkConsistentRename(spec),
	...checkUnrelatedAddition(spec),
	...checkGeneratorIdempotence(spec),
];

export const formatRelationFailures = (
	failures: readonly RelationFailure[],
): string =>
	failures
		.map(
			(failure) =>
				`  [${failure.relation}] ${failure.message}${
					failure.detail
						? `\n${failure.detail
								.split("\n")
								.map((line) => `      ${line}`)
								.join("\n")}`
						: ""
				}`,
		)
		.join("\n");
