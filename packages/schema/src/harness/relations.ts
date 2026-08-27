/**
 * Metamorphic relations that compare behavior without an external oracle.
 *
 * These are preferred over static invariants wherever both apply, because they
 * compare the system against *itself* under a transformation whose effect is
 * known — which catches wrong answers that no amount of "does this field
 * resolve" checking can.
 *
 * The live-database relations (`MET-004`, `MET-005`, `MET-006`) need a real
 * server and live in `oracle/`.
 */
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

const emit = (spec: SchemaSpec, dialect: Dialect): PrintResult =>
	generateSQL({ dialect, schema: materialize(spec) });

const emitTriggers = (spec: SchemaSpec, dialect: Dialect): PrintResult =>
	generateTriggers({ dialect, schema: materialize(spec) });

/** Every artifact a spec produces, as one comparable bundle. */
export const artifacts = (spec: SchemaSpec): Record<string, string[]> => {
	const out: Record<string, string[]> = {};
	for (const dialect of DIALECTS) {
		out[`sql:${dialect}`] = emit(spec, dialect).sql;
		out[`triggers:${dialect}`] = emitTriggers(spec, dialect).sql;
	}
	return out;
};

export const checkDeterminism = (
	spec: SchemaSpec,
	runs = 3,
): RelationFailure[] => {
	const first = artifacts(spec);
	const failures: RelationFailure[] = [];
	for (let run = 1; run < runs; run += 1) {
		const again = artifacts(cloneSpec(spec));
		for (const key of Object.keys(first)) {
			const a = (first[key] ?? []).join("\n");
			const b = (again[key] ?? []).join("\n");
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

/**
 * Permuting the `tables` record permutes the emitted statements and changes
 * nothing else: the multiset of statements is invariant.
 *
 * The multiset, not the sequence — statement ORDER is expected to follow the
 * declaration order, and asserting it does not would be asserting the opposite
 * of `DET-005`.
 */
export const checkTableReordering = (spec: SchemaSpec): RelationFailure[] => {
	if (spec.tables.length < 2) return [];
	const reversed: SchemaSpec = { tables: [...spec.tables].reverse() };
	const before = artifacts(spec);
	let after: Record<string, string[]>;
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
	for (const key of Object.keys(before)) {
		const a = [...(before[key] ?? [])].sort();
		const b = [...(after[key] ?? [])].sort();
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

/**
 * Renaming a table changes the output only by that substitution.
 *
 * The replacement name is chosen the same length as the original so that no
 * derived identifier changes its truncation behavior — otherwise this relation
 * would merely rediscover `UNQ-007`, which has its own dedicated check.
 */
export const checkConsistentRename = (spec: SchemaSpec): RelationFailure[] => {
	// The expected output is computed by textual substitution, so the relation
	// only holds for a name that is not a SUBSTRING of another identifier —
	// otherwise the substitution rewrites names the rename did not touch and the
	// relation reports its own arithmetic as a defect. The generator deliberately
	// produces sibling tables sharing a 51-character prefix (for UNQ-007), which
	// is exactly that case.
	//
	// It also only holds for a table none of whose DERIVED names truncate. The
	// MySQL foreign-key emulation name is `senly_fk_<table>_<column>_del` cut to
	// 64 characters (`sql.ts:410,500`), so for a long table name the emitted
	// identifier is a PREFIX of the derived one — substituting the full name into
	// the expected output finds nothing to replace, and the relation reports the
	// truncation rather than a rename defect. Truncation-sensitivity of derived
	// names is `UNQ-007`/`UNQ-008`'s job, not this one's.
	//
	// The MySQL enum-domain CHECK is the same class of case for a different
	// reason. Its name is `senly_enum_<table>_<column>` while that fits 64, and a
	// bounded `senly_enum_<hash>` when it does not (`derived-names.ts`). The
	// fallback exists so that adding the CHECK never refuses a schema that was
	// legal before it — but a hash is not a textual function of the table name,
	// so substituting the new name into the expected output finds nothing to
	// replace. Same conclusion as above: skip the table, because this relation
	// asks whether a rename LEAKS, not whether a derived name is bounded.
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
				// The emitter derives the trigger from the column's PHYSICAL name
				// (`mysqlForeignKeyTriggerName`), not the spec's property name —
				// checking against the property under-measures the length.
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
	let after: Record<string, string[]>;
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
	for (const key of Object.keys(before)) {
		const expected = (before[key] ?? []).map(substitute).join("\n");
		const actual = (after[key] ?? []).join("\n");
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

/**
 * Adding a table that references nothing and is referenced by nothing adds only
 * its own statements. Every pre-existing statement must survive unchanged —
 * a violation means the generator has global state (the enum-type map, the
 * global constraint-name namespace) leaking across tables.
 */
export const checkUnrelatedAddition = (spec: SchemaSpec): RelationFailure[] => {
	const key = "harness_unrelated_probe";
	if (spec.tables.some((table) => table.name === key)) return [];
	const extended: SchemaSpec = {
		tables: [...spec.tables, unrelatedTable(key)],
	};
	const before = artifacts(spec);
	let after: Record<string, string[]>;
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
	for (const key2 of Object.keys(before)) {
		const original = before[key2] ?? [];
		const extendedStatements = after[key2] ?? [];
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

/**
 * `generateSQL` over an already-compiled IR is byte-identical to the first run.
 *
 * Generators accept compiled `SchemaIR` directly, so repeated generation must
 * be a pure function of the same input. A difference exposes IR mutation.
 */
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

/** Every oracle-free relation, for one spec. */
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
