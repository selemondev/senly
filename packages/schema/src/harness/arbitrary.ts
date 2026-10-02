// Hazard axes bias seeded samples toward edge cases that uniform generation rarely reaches.
// Retired axes are shapes the compiler refuses; the malformed cases cover them.

import type { ColumnDataType } from "@/engine/ir";
import { Rng } from "@/harness/rng";
import type {
	CheckSpec,
	ColumnSpec,
	ForeignKeySpec,
	GuardSpec,
	IndexSpec,
	PredicateSpec,
	SchemaSpec,
	TableSpec,
	UniqueSpec,
} from "@/harness/spec";

export type Hazard =
	/** Names at the 63-character limit to stress derived-name validation. */
	| "maximal-identifiers"
	/** Retired: refused by `identifier_case_collision`. */
	| "case-collisions"
	/** Foreign-key cycles and self-references. */
	| "cycles"
	/** NOT NULL foreign keys for acyclic graphs. All-NOT-NULL cycles are refused. */
	| "not-null-foreign-keys"
	/** Mutation guards on a third of generated tables. */
	| "mutation-guards"
	/** Backslashes in terminal freeze values. */
	| "escaping"
	/** Partial unique indexes, which drive the MySQL generated-column emulation. */
	| "partial-uniques"
	/** Retired: refused by `unportable_inline_unique`. */
	| "wide-inline-uniques"
	/** Retired: refused by `invalid_auto_increment_column`. */
	| "loose-auto-increment"
	| "bigint-defaults"
	/** Retired: `enumName` is always derived. */
	| "unnamed-enums"
	/** Retired: refused by `invalid_enum_value_length`. */
	| "long-enum-labels"
	/** Retired: refused by `empty_expression`. */
	| "empty-predicates"
	/** Cascading updates on columns read by checks. */
	| "cascading-updates"
	/** Retired: refused by `unportable_foreign_key_width`. */
	| "mixed-width-keys"
	/** Nested expressions up to depth 40; the depth-64 invariant is unreachable here. */
	| "deep-expressions"
	/** Tables with no columns beyond the id, and tables with very many columns. */
	| "degenerate-shapes";

export const ALL_HAZARDS: readonly Hazard[] = [
	"maximal-identifiers",
	"case-collisions",
	"cycles",
	"not-null-foreign-keys",
	"mutation-guards",
	"escaping",
	"partial-uniques",
	"wide-inline-uniques",
	"loose-auto-increment",
	"bigint-defaults",
	"unnamed-enums",
	"long-enum-labels",
	"empty-predicates",
	"cascading-updates",
	"mixed-width-keys",
	"deep-expressions",
	"degenerate-shapes",
];

export interface GenConfig {
	minTables: number;
	maxTables: number;
	minColumns: number;
	maxColumns: number;
	hazards: readonly Hazard[];
}

export const WELL_FORMED: GenConfig = {
	minTables: 1,
	maxTables: 5,
	minColumns: 1,
	maxColumns: 8,
	hazards: [],
};

export const ALL_HAZARDS_CONFIG: GenConfig = {
	minTables: 2,
	maxTables: 7,
	minColumns: 1,
	maxColumns: 10,
	hazards: ALL_HAZARDS,
};

/** Every scalar type, weighted towards the ones with interesting lowering. */
const SCALAR_TYPES: readonly (readonly [ColumnDataType, number])[] = [
	["string", 6],
	["integer", 4],
	["bigint", 3],
	["boolean", 3],
	["timestamptz", 3],
	["timestamp", 2],
	["uuid", 2],
	["enum", 3],
	["decimal", 2],
	["text", 2],
	["json", 1],
	["date", 1],
];

const WORDS = [
	"order",
	"line",
	"ledger",
	"entry",
	"payout",
	"invoice",
	"party",
	"batch",
	"note",
	"event",
	"token",
	"quota",
	"tier",
	"hold",
	"claim",
];

class NameSource {
	private used = new Set<string>();
	constructor(private readonly rng: Rng) {}

	/** A fresh snake_case identifier, optionally padded to `pad` characters. */
	next(prefix: string, pad?: number): string {
		for (let attempt = 0; attempt < 1000; attempt += 1) {
			const word = this.rng.pick(WORDS);
			let candidate = `${prefix}_${word}_${this.rng.int(0, 9999)}`;
			if (pad && candidate.length < pad) {
				candidate = `${candidate}_${"x".repeat(pad - candidate.length - 1)}`;
			}
			if (pad) candidate = candidate.slice(0, pad);
			if (!this.used.has(candidate)) {
				this.used.add(candidate);
				return candidate;
			}
		}
		const fallback = `${prefix}_${this.used.size}`;
		this.used.add(fallback);
		return fallback;
	}

	claim(name: string): string {
		this.used.add(name);
		return name;
	}
}

const enumValues = (rng: Rng, long: boolean): string[] => {
	const count = rng.int(2, 4);
	const out: string[] = [];
	for (let index = 0; index < count; index += 1) {
		out.push(
			long && index === 0
				? `Z${"o".repeat(rng.int(64, 90))}`
				: `${rng.pick(["ALPHA", "BETA", "GAMMA", "DELTA", "OMEGA"])}${index}`,
		);
	}
	return [...new Set(out)];
};

const literalDefault = (
	rng: Rng,
	spec: ColumnSpec,
	allowBigint: boolean,
): ColumnSpec["default"] => {
	switch (spec.type) {
		case "string":
			return { kind: "literal", value: "seed" };
		case "uuid":
			return { kind: "literal", value: "00000000-0000-7000-8000-000000000000" };
		case "integer":
			return { kind: "literal", value: rng.int(0, 100) };
		case "bigint":
			return allowBigint
				? { kind: "literal", value: { bigint: String(rng.int(0, 100)) } }
				: undefined;
		case "boolean":
			return { kind: "literal", value: rng.bool() };
		case "decimal": {
			const scale = spec.scale ?? 0;
			return {
				kind: "literal",
				value: scale === 0 ? "0" : `0.${"0".repeat(scale)}`,
			};
		}
		case "enum":
			return { kind: "literal", value: spec.enumValues?.[0] ?? "ALPHA0" };
		case "json":
			return { kind: "json", value: { seeded: true } };
		case "timestamp":
		case "timestamptz":
			return { kind: "now" };
		default:
			return undefined;
	}
};

const generateColumn = (
	rng: Rng,
	names: NameSource,
	hazards: ReadonlySet<Hazard>,
): ColumnSpec => {
	const type = rng.weighted(SCALAR_TYPES);
	const maximal = hazards.has("maximal-identifiers") && rng.bool(0.15);
	// Authored names stop at PostgreSQL's 63 bytes; derived names are validated separately.
	const nameCap = 63;
	const property = names.next("c", maximal ? nameCap : undefined);
	const spec: ColumnSpec = { property, name: property, type };

	if (type === "string") {
		spec.length =
			hazards.has("wide-inline-uniques") && rng.bool(0.3)
				? rng.int(800, 2000)
				: rng.int(8, 191);
	}
	if (type === "enum") {
		// Long enum labels are refused, so they belong to the malformed cases.
		spec.enumValues = enumValues(rng, false);
		if (hazards.has("escaping") && spec.enumValues[0]) {
			spec.enumValues[0] = `${spec.enumValues[0]}\\X`;
		}
		spec.enumName = `${property}_kind`.slice(0, 63);
	}
	if (type === "decimal") {
		spec.precision = rng.int(4, 38);
		spec.scale = rng.int(0, Math.min(spec.precision, 12));
	}

	if (rng.bool(0.4)) spec.notNull = true;

	if (rng.bool(0.35)) {
		const value = literalDefault(rng, spec, hazards.has("bigint-defaults"));
		if (value) spec.default = value;
	}

	const uniqueCapable = !["text", "json", "id"].includes(type);
	// Over-budget keys are malformed cases, not useful well-formed samples.
	const completeKeyFits =
		type !== "string" || (spec.length ?? 191) * 4 + 2 <= 2_600;
	if (uniqueCapable && completeKeyFits && rng.bool(0.12)) spec.unique = true;
	// The derived `<table>_<column>_idx` can exceed 63; the caller checks its length before materializing.
	if (uniqueCapable && completeKeyFits && rng.bool(0.15)) spec.indexed = true;

	// MySQL rejects auto-increment columns that lead no key, so they stay in the malformed suite.
	if (type === "uuid" && rng.bool(0.25)) spec.defaultUuidV7 = true;
	if ((type === "timestamp" || type === "timestamptz") && rng.bool(0.2)) {
		spec.onUpdateNow = true;
	}
	return spec;
};

const nestPredicate = (
	rng: Rng,
	base: PredicateSpec,
	depth: number,
): PredicateSpec => {
	let out = base;
	for (let level = 0; level < depth; level += 1) {
		out = rng.bool()
			? { kind: "and", terms: [out] }
			: { kind: "or", terms: [out] };
	}
	return out;
};

const generatePredicate = (
	rng: Rng,
	columns: readonly ColumnSpec[],
	hazards: ReadonlySet<Hazard>,
): PredicateSpec | undefined => {
	// `id` is NOT NULL and database-assigned, so a predicate over it has no falsifying witness.
	const usable = columns.filter(
		(column) => !column.array && column.type !== "id",
	);
	if (usable.length === 0) return undefined;
	const target = rng.pick(usable);
	const base: PredicateSpec =
		target.type === "boolean"
			? { kind: "eq", column: target.property, value: true }
			: target.type === "integer" || target.type === "bigint"
				? { kind: "gt", column: target.property, value: rng.int(1, 5) }
				: target.type === "string"
					? rng.bool()
						? { kind: "like", column: target.property, pattern: "A%" }
						: { kind: "matches", column: target.property, pattern: "^254" }
					: { kind: "isNotNull", column: target.property };
	if (hazards.has("deep-expressions") && rng.bool(0.2)) {
		return nestPredicate(rng, base, rng.int(4, 40));
	}
	return base;
};

const generateChecks = (
	rng: Rng,
	names: NameSource,
	columns: readonly ColumnSpec[],
	hazards: ReadonlySet<Hazard>,
): CheckSpec[] => {
	const out: CheckSpec[] = [];
	const numeric = columns.filter(
		(column) =>
			!column.array && ["integer", "bigint", "decimal"].includes(column.type),
	);
	const booleans = columns.filter(
		(column) => !column.array && column.type === "boolean",
	);
	// `id` is always NOT NULL, so a helper that needs a NULL witness can't be tested through it.
	const nullable = columns.filter(
		(column) => !column.notNull && !column.array && column.type !== "id",
	);

	if (numeric.length > 0 && rng.bool(0.5)) {
		const target = rng.pick(numeric);
		out.push(
			rng.bool()
				? { name: names.next("chk"), kind: "positive", column: target.property }
				: {
						name: names.next("chk"),
						kind: "nonNegative",
						column: target.property,
					},
		);
	}
	if (booleans.length > 0 && nullable.length > 0 && rng.bool(0.3)) {
		const when = rng.pick(booleans);
		const required = nullable.filter(
			(column) => column.property !== when.property,
		);
		if (required.length > 0) {
			out.push({
				name: names.next("chk"),
				kind: "requiredWhen",
				when: when.property,
				require: [rng.pick(required).property],
			});
		}
	}
	if (nullable.length > 1 && rng.bool(0.25)) {
		out.push({
			name: names.next("chk"),
			kind: "atLeastOne",
			columns: rng.sample(nullable, 2).map((column) => column.property),
		});
	}
	if (rng.bool(0.3)) {
		const found = generatePredicate(rng, columns, hazards);
		if (found) {
			out.push({
				name: names.next("chk"),
				kind: "predicate",
				predicate: found,
			});
		}
	}
	// Empty logical predicates are refused, so none are generated.
	return out;
};

// The validator rejects duplicate checks; hitting that at random only burns samples.
const dedupeChecks = (checks: readonly CheckSpec[]): CheckSpec[] => {
	const seen = new Set<string>();
	const out: CheckSpec[] = [];
	for (const check of checks) {
		const { name: _name, ...rest } = check;
		const key = JSON.stringify(rest);
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(check);
	}
	return out;
};

const generateGuard = (
	rng: Rng,
	columns: readonly ColumnSpec[],
	hazards: ReadonlySet<Hazard>,
): GuardSpec | undefined => {
	if (!hazards.has("mutation-guards") || !rng.bool(0.35)) return undefined;
	const enums = columns.filter(
		(column) => column.type === "enum" && !column.array,
	);
	if (enums.length > 0 && rng.bool(0.4)) {
		const target = rng.pick(enums);
		const values = target.enumValues ?? ["ALPHA0"];
		const chosen = [values[0] as string];
		return { kind: "freezeWhen", column: target.property, values: chosen };
	}
	return rng.bool() ? { kind: "immutable" } : { kind: "undeletable" };
};

export const generateSpec = (
	seed: number,
	config: GenConfig = ALL_HAZARDS_CONFIG,
): SchemaSpec => {
	const rng = new Rng(seed);
	const hazards = new Set(config.hazards);
	const names = new NameSource(rng);
	const tableCount = rng.int(config.minTables, config.maxTables);

	const tables: TableSpec[] = [];
	for (let index = 0; index < tableCount; index += 1) {
		const maximal = hazards.has("maximal-identifiers") && rng.bool(0.25);
		// Names sharing the first 51 bytes collide after the `senly_guard_` prefix and 63-byte truncation.
		// Random padding rarely produces that pair, so it is built explicitly.
		const sibling =
			maximal && tables.length > 0 && rng.bool(0.5)
				? names.claim(
						`${(tables[rng.int(0, tables.length - 1)] as TableSpec).name
							.padEnd(51, "z")
							.slice(0, 51)}_sib${index}`,
					)
				: undefined;
		const key = sibling ?? names.next("t", maximal ? 55 : undefined);
		// A guard adds 21 characters to the table name, so guards skip tables with no budget left.
		const guardNameBudget = key.length + 21 <= 63;
		const columnCount =
			hazards.has("degenerate-shapes") && rng.bool(0.1)
				? rng.int(0, 1)
				: rng.int(config.minColumns, config.maxColumns);

		const columns: ColumnSpec[] = [
			{
				property: "id",
				name: "id",
				type: "id",
			},
		];
		for (let position = 0; position < columnCount; position += 1) {
			columns.push(generateColumn(rng, names, hazards));
		}
		// Case-only collisions are refused, so they belong to the malformed cases.

		// Drop `.index()` when its derived name would exceed 63; that rejection has its own case.
		for (const columnSpec of columns) {
			if (columnSpec.indexed && `${key}_${columnSpec.name}_idx`.length > 63) {
				columnSpec.indexed = false;
			}
		}
		const columnIndexDefinitions = new Set(
			columns.flatMap((columnSpec) =>
				columnSpec.indexed ? [columnSpec.name] : [],
			),
		);

		const indexes: IndexSpec[] = [];
		const uniques: UniqueSpec[] = [];
		const indexable = columns.filter(
			(column) =>
				!column.array &&
				!["text", "json"].includes(column.type) &&
				(column.type !== "string" || (column.length ?? 191) <= 300),
		);
		const definition = (members: readonly string[]): string =>
			members
				.map(
					(property) =>
						columns.find((c) => c.property === property)?.name ?? property,
				)
				.join(",");

		if (indexable.length > 0 && rng.bool(0.5)) {
			const members = rng
				.sample(indexable, rng.int(1, 2))
				.map((c) => c.property);
			// Duplicate indexes are rejected and covered by a dedicated case.
			if (!columnIndexDefinitions.has(definition(members))) {
				indexes.push({
					name: names.next("idx", maximal ? 63 : undefined),
					columns: members,
				});
			}
		}
		// The database picks the identity value, so a unique key on it can never collide.
		const uniquable = indexable.filter(
			(column) =>
				!column.unique &&
				column.type !== "id" &&
				(column.type !== "string" || (column.length ?? 191) <= 300),
		);
		if (uniquable.length > 0 && rng.bool(0.4)) {
			const members = rng
				.sample(uniquable, rng.int(1, 2))
				.map((c) => c.property);
			const where =
				hazards.has("partial-uniques") && rng.bool(0.5)
					? generatePredicate(rng, columns, hazards)
					: undefined;
			// MySQL derives `senly_<name>` capped at 64, so a partial unique name gets at most 58 characters.
			uniques.push({
				name: names.next("uq", maximal ? (where ? 58 : 63) : undefined),
				columns: members,
				...(where ? { where } : {}),
			});
		}

		const checks = dedupeChecks(generateChecks(rng, names, columns, hazards));

		tables.push({
			key,
			name: key,
			columns,
			checks,
			indexes,
			uniques,
			foreignKeys: [],
			...(() => {
				if (!guardNameBudget) return {};
				const guard = generateGuard(rng, columns, hazards);
				return guard ? { guard } : {};
			})(),
		});
	}

	// Foreign keys come last so every table already exists as a target.
	for (const [position, table] of tables.entries()) {
		const candidates = hazards.has("cycles")
			? tables
			: tables.slice(0, position); // acyclic by construction otherwise
		if (candidates.length === 0) continue;
		if (!rng.bool(0.6)) continue;

		const target = rng.pick(candidates);
		// Match the bigint `id` targets; mixed widths are malformed cases.
		const localType = "bigint";
		const fkColumn: ColumnSpec = {
			property: names.next("fk"),
			name: names.next("fkc"),
			type: localType,
			// A NOT NULL FK cycle is uninsertable, so FKs stay nullable whenever cycles are on.
			...(hazards.has("not-null-foreign-keys") &&
			!hazards.has("cycles") &&
			rng.bool(0.5)
				? { notNull: true }
				: {}),
		};
		table.columns.push(fkColumn);

		// MySQL lowers non-self writing actions through parent triggers, but a self-reference stays native, so a guarded one gets no writing actions.
		const guardedSelfReference = target === table && table.guard !== undefined;
		const onDelete = rng.weighted([
			[undefined, 3],
			...(!guardedSelfReference
				? ([
						["cascade" as const, 3],
						...(fkColumn.notNull ? [] : [["set_null" as const, 2] as const]),
					] as const)
				: []),
			["restrict" as const, 2],
			["no_action" as const, 1],
		]);
		const wantsCheckOnFk = hazards.has("cascading-updates") && rng.bool(0.5);
		const onUpdate =
			!guardedSelfReference &&
			hazards.has("cascading-updates") &&
			rng.bool(0.25)
				? ("cascade" as const)
				: undefined;
		const writingSelfReference =
			target === table &&
			(onDelete === "cascade" ||
				onDelete === "set_null" ||
				onUpdate === "cascade" ||
				onUpdate === "set_null");

		const fk: ForeignKeySpec = {
			name: names.next(
				"fk_c",
				hazards.has("maximal-identifiers") && rng.bool(0.2) ? 63 : undefined,
			),
			columns: [fkColumn.property],
			targetTable: target.key,
			targetColumns: ["id"],
			...(onDelete ? { onDelete } : {}),
			...(onUpdate ? { onUpdate } : {}),
		};
		table.foreignKeys.push(fk);

		// A CHECK on a native writing self-reference is refused, so it lives in malformed.ts.
		if (wantsCheckOnFk && !writingSelfReference) {
			table.checks.push({
				name: names.next("chk"),
				kind: "nonNegative",
				column: fkColumn.property,
			});
			table.checks = dedupeChecks(table.checks);
		}
	}

	return { tables };
};

export const generateSpecs = (
	seedList: readonly number[],
	config?: GenConfig,
): { seed: number; spec: SchemaSpec }[] =>
	seedList.map((seed) => ({ seed, spec: generateSpec(seed, config) }));
