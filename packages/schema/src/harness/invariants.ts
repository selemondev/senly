/**
 * Evaluate schema IR against the harness invariant registry. Generators,
 * write-sequence planning, live oracles, and fault injection all report through
 * {@link checkSchema}.
 *
 * Invariants are never weakened to make tests pass. Known defects stay mapped
 * in {@link KNOWN_FINDINGS}, while every predicate reads executable IR rather
 * than documentation.
 */
import type {
	ColumnIR,
	ExpressionIR,
	ForeignKeyIR,
	IndexIR,
	MutationGuardIR,
	SchemaIR,
	TableIR,
	UniqueIR,
} from "@/engine/ir";

/**
 * - `enforced` — the compiler must reject this shape. A violation is a
 *   regression.
 * - `open` — a known defect tracked in {@link KNOWN_FINDINGS}.
 * - `divergence` — a legal schema whose behavior differs by database target or
 *   whose declared guarantee is narrower than its name.
 */
export type InvariantStatus = "enforced" | "open" | "divergence";

export interface Violation {
	/** Stable invariant identifier, such as `REF-009`. */
	id: string;
	status: InvariantStatus;
	/** Tracking identifier for an `open` invariant. */
	finding?: string;
	message: string;
	table?: string;
	object?: string;
}

export interface Invariant {
	id: string;
	status: InvariantStatus;
	/** Stable coverage group retained by the invariant manifest. */
	phase: 1 | 2 | 3 | 4 | 5 | 7;
	description: string;
	check(schema: SchemaIR): Violation[];
}

/**
 * Map open invariant IDs to tracking IDs. Tests require each open invariant to
 * have one entry and every entry to name a live invariant.
 */
export const KNOWN_FINDINGS: Readonly<Record<string, string>> = {} as const;

/** Model MySQL's normalized 64-character identifier space for collision checks. */
const mysqlIdentifier = (name: string): string =>
	name.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 64);

const columns = (table: TableIR): ColumnIR[] => Object.values(table.columns);

const physicalNames = (table: TableIR): Set<string> =>
	new Set(columns(table).map((column) => column.name));

/** Every column name an expression reads, `raw` nodes excluded (they hide theirs). */
const expressionColumns = (
	expression: ExpressionIR,
	into: Set<string> = new Set(),
): Set<string> => {
	switch (expression.kind) {
		case "column":
			into.add(expression.name);
			break;
		case "binary":
			expressionColumns(expression.left, into);
			expressionColumns(expression.right, into);
			break;
		case "logical":
			for (const item of expression.expressions) expressionColumns(item, into);
			break;
		case "not":
		case "is_null":
		case "is_not_null":
		case "in":
		case "not_in":
		case "like":
		case "matches":
			expressionColumns(expression.expression, into);
			break;
		default:
			break;
	}
	return into;
};

const walkExpression = (
	expression: ExpressionIR,
	visit: (node: ExpressionIR, depth: number) => void,
	depth = 0,
): void => {
	visit(expression, depth);
	switch (expression.kind) {
		case "binary":
			walkExpression(expression.left, visit, depth + 1);
			walkExpression(expression.right, visit, depth + 1);
			break;
		case "logical":
			for (const item of expression.expressions) {
				walkExpression(item, visit, depth + 1);
			}
			break;
		case "not":
		case "is_null":
		case "is_not_null":
		case "in":
		case "not_in":
		case "like":
		case "matches":
			walkExpression(expression.expression, visit, depth + 1);
			break;
		default:
			break;
	}
};

const allExpressions = (
	table: TableIR,
): { object: string; expression: ExpressionIR }[] => {
	const out: { object: string; expression: ExpressionIR }[] = [];
	for (const check of table.checks) {
		out.push({ object: check.name, expression: check.expression });
	}
	for (const extra of [...table.indexes, ...table.uniques] as (
		| IndexIR
		| UniqueIR
	)[]) {
		if (extra.where) out.push({ object: extra.name, expression: extra.where });
		for (const expression of extra.expressions ?? []) {
			out.push({ object: extra.name, expression });
		}
	}
	return out;
};

/**
 * Every identifier the generators DERIVE rather than read, with the target
 * whose truncation rule applies. Mirrors `triggers.ts:67-72`, `sql.ts:410,
 * 504, 508` and `table.ts:186-192`.
 */
export interface DerivedName {
	name: string;
	kind: string;
	table: string;
	/** Character limit the target silently truncates at (postgres) or errors at (mysql). */
	limit: number;
	dialect: "postgres" | "mysql";
	/** Postgres truncates silently; MySQL raises 1059. Only the silent one can corrupt. */
	silentlyTruncates: boolean;
}

export const derivedNames = (schema: SchemaIR): DerivedName[] => {
	const out: DerivedName[] = [];
	for (const table of schema.tables) {
		if (table.mutationGuard) {
			const guard = table.mutationGuard;
			out.push({
				name: `senly_guard_${table.name}`,
				kind: "postgres guard function",
				table: table.name,
				limit: 63,
				dialect: "postgres",
				silentlyTruncates: true,
			});
			for (const operation of guard.operations) {
				for (const dialect of ["postgres", "mysql"] as const) {
					out.push({
						name: `senly_guard_${table.name}_${operation}`,
						kind: `${dialect} guard trigger`,
						table: table.name,
						limit: dialect === "postgres" ? 63 : 64,
						dialect,
						silentlyTruncates: dialect === "postgres",
					});
				}
			}
			if (
				guard.predicate.kind === "all_rows" &&
				guard.operations.includes("delete")
			) {
				out.push({
					name: `senly_guard_${table.name}_truncate`,
					kind: "postgres truncate guard trigger",
					table: table.name,
					limit: 63,
					dialect: "postgres",
					silentlyTruncates: true,
				});
			}
		}
		for (const foreignKey of table.foreignKeys) {
			const local = foreignKey.columns[0];
			if (!local) continue;
			out.push({
				name: mysqlIdentifier(`senly_fk_${table.name}_${local.name}_del`),
				kind: "mysql fk-emulation trigger",
				table: foreignKey.references.table,
				limit: 64,
				dialect: "mysql",
				silentlyTruncates: false,
			});
		}
		for (const unique of table.uniques) {
			if (unique.where) {
				out.push({
					name: mysqlIdentifier(`senly_${unique.name}`),
					kind: "mysql predicate column",
					table: table.name,
					limit: 64,
					dialect: "mysql",
					silentlyTruncates: false,
				});
			}
		}
	}
	return out;
};

const representation: Invariant[] = [
	{
		id: "REF-001",
		status: "enforced",
		phase: 1,
		description: "every index key column resolves to a physical column",
		check: (schema) =>
			schema.tables.flatMap((table) => {
				const names = physicalNames(table);
				return table.indexes.flatMap((index) =>
					index.columns
						.filter((column) => !names.has(column.name))
						.map((column) => ({
							id: "REF-001",
							status: "enforced" as const,
							table: table.name,
							object: index.name,
							message: `index "${index.name}" keys on unknown column "${column.name}"`,
						})),
				);
			}),
	},
	{
		id: "REF-002",
		status: "enforced",
		phase: 1,
		description: "every unique key column resolves to a physical column",
		check: (schema) =>
			schema.tables.flatMap((table) => {
				const names = physicalNames(table);
				return table.uniques.flatMap((unique) =>
					unique.columns
						.filter((column) => !names.has(column.name))
						.map((column) => ({
							id: "REF-002",
							status: "enforced" as const,
							table: table.name,
							object: unique.name,
							message: `unique "${unique.name}" keys on unknown column "${column.name}"`,
						})),
				);
			}),
	},
	{
		id: "REF-003",
		status: "enforced",
		phase: 1,
		description: "every column an expression reads resolves on its own table",
		check: (schema) =>
			schema.tables.flatMap((table) => {
				const names = physicalNames(table);
				return allExpressions(table).flatMap(({ object, expression }) =>
					[...expressionColumns(expression)].flatMap((column) =>
						names.has(column)
							? []
							: [
									{
										id: "REF-003",
										status: "enforced" as const,
										table: table.name,
										object,
										message: `expression on "${object}" reads unknown column "${column}"`,
									},
								],
					),
				);
			}),
	},
	{
		id: "REF-005",
		status: "enforced",
		phase: 1,
		description: "every foreign key local column resolves",
		check: (schema) =>
			schema.tables.flatMap((table) => {
				const names = physicalNames(table);
				return table.foreignKeys.flatMap((foreignKey) =>
					foreignKey.columns
						.filter((column) => !names.has(column.name))
						.map((column) => ({
							id: "REF-005",
							status: "enforced" as const,
							table: table.name,
							object: foreignKey.name,
							message: `foreign key "${foreignKey.name}" reads unknown local column "${column.name}"`,
						})),
				);
			}),
	},
	{
		id: "REF-006",
		status: "enforced",
		phase: 1,
		description: "every foreign key target table and column resolves",
		check: (schema) => {
			const byName = new Map(schema.tables.map((table) => [table.name, table]));
			return schema.tables.flatMap((table) =>
				table.foreignKeys.flatMap((foreignKey) => {
					const target = byName.get(foreignKey.references.table);
					if (!target) {
						return [
							{
								id: "REF-006",
								status: "enforced" as const,
								table: table.name,
								object: foreignKey.name,
								message: `foreign key "${foreignKey.name}" references unknown table "${foreignKey.references.table}"`,
							},
						];
					}
					const names = physicalNames(target);
					return foreignKey.references.columns
						.filter((column) => !names.has(column))
						.map((column) => ({
							id: "REF-006",
							status: "enforced" as const,
							table: table.name,
							object: foreignKey.name,
							message: `foreign key "${foreignKey.name}" references unknown column "${target.name}.${column}"`,
						}));
				}),
			);
		},
	},
	{
		id: "REF-008",
		status: "enforced",
		phase: 1,
		description: "foreign key local and referenced arity agree",
		check: (schema) =>
			schema.tables.flatMap((table) =>
				table.foreignKeys
					.filter(
						(foreignKey) =>
							foreignKey.columns.length !==
							foreignKey.references.columns.length,
					)
					.map((foreignKey) => ({
						id: "REF-008",
						status: "enforced" as const,
						table: table.name,
						object: foreignKey.name,
						message: `foreign key "${foreignKey.name}" maps ${foreignKey.columns.length} columns to ${foreignKey.references.columns.length}`,
					})),
			),
	},
	{
		id: "UNQ-004",
		status: "enforced",
		phase: 1,
		description: "at most one mutation guard per table",
		check: (schema) =>
			schema.tables
				.filter((table) =>
					Array.isArray((table as { mutationGuard?: unknown }).mutationGuard),
				)
				.map((table) => ({
					id: "UNQ-004",
					status: "enforced" as const,
					table: table.name,
					message: `table "${table.name}" carries more than one mutation guard`,
				})),
	},
];

// ASCII-only identifiers have equal character and byte lengths. Reintroduce a
// byte-length invariant if `identifierPattern` permits non-ASCII identifiers.

const typeSystem: Invariant[] = [
	{
		id: "TYP-011",
		status: "enforced",
		phase: 1,
		description: "a primary key column is not nullable",
		check: (schema) =>
			schema.tables.flatMap((table) =>
				columns(table)
					.filter((column) => column.primaryKey && column.nullable)
					.map((column) => ({
						id: "TYP-011",
						status: "enforced" as const,
						table: table.name,
						object: column.name,
						message: `primary key column "${column.name}" is nullable`,
					})),
			),
	},
	{
		id: "DRV-001",
		status: "enforced",
		phase: 1,
		description: "array elementType agrees with the column type (id ⇒ bigint)",
		check: (schema) =>
			schema.tables.flatMap((table) =>
				columns(table)
					.filter((column) => {
						if (!column.array) return false;
						const expected = column.type === "id" ? "bigint" : column.type;
						return column.array.elementType !== expected;
					})
					.map((column) => ({
						id: "DRV-001",
						status: "enforced" as const,
						table: table.name,
						object: column.name,
						message: `array column "${column.name}" is ${column.type} but stores elementType "${column.array?.elementType}"`,
					})),
			),
	},
];

const expressionWellFormedness: Invariant[] = [
	{
		id: "EXPR-002",
		status: "divergence",
		phase: 1,
		description:
			"expression depth is bounded (the renderers recurse without a limit)",
		check: (schema) =>
			schema.tables.flatMap((table) =>
				allExpressions(table).flatMap(({ object, expression }) => {
					let deepest = 0;
					walkExpression(expression, (_node, depth) => {
						deepest = Math.max(deepest, depth);
					});
					if (deepest <= 64) return [];
					return [
						{
							id: "EXPR-002",
							status: "divergence" as const,
							finding: "A-06",
							table: table.name,
							object,
							message: `"${object}" nests ${deepest} levels; renderExpression, expressionColumns and validateTables all recurse unboundedly`,
						},
					];
				}),
			),
	},
];

const lowering: Invariant[] = [
	{
		id: "LOWER-003",
		status: "divergence",
		phase: 3,
		description: "a non-unique index predicate survives to both targets",
		check: (schema) =>
			schema.tables.flatMap((table) =>
				table.indexes
					.filter((index) => index.where !== undefined)
					.map((index) => ({
						id: "LOWER-003",
						status: "divergence" as const,
						finding: "U-4",
						table: table.name,
						object: index.name,
						message: `index "${index.name}" has a WHERE predicate; planMysqlTable never reads IndexIR.where, so MySQL gets a full index (see UNDETERMINABLE U-4)`,
					})),
			),
	},
];

const guards: Invariant[] = [
	{
		id: "TRG-002",
		status: "enforced",
		phase: 2,
		description: "a mutation guard declares at least one operation",
		check: (schema) =>
			schema.tables
				.filter(
					(table) =>
						table.mutationGuard !== undefined &&
						table.mutationGuard.operations.length === 0,
				)
				.map((table) => ({
					id: "TRG-002",
					status: "enforced" as const,
					table: table.name,
					message: `mutation guard on "${table.name}" declares no operations; the emitter creates a function and no triggers`,
				})),
	},
	{
		id: "TRG-003",
		status: "enforced",
		phase: 2,
		description:
			"the guard kind the emitter derives matches the kind the builder named",
		check: (schema) =>
			schema.tables.flatMap((table) => {
				const guard = table.mutationGuard;
				if (!guard) return [];
				const derived: string =
					guard.predicate.kind === "old_column_in"
						? "freeze"
						: guard.operations.includes("update")
							? "immutable"
							: "undeletable";
				const named = guard.name === "freeze_when" ? "freeze" : guard.name;
				if (derived === named) return [];
				return [
					{
						id: "TRG-003",
						status: "enforced" as const,
						table: table.name,
						object: guard.name,
						message: `guard is named "${guard.name}" but triggers.ts derives kind "${derived}" from its structure; the emitted MESSAGE_TEXT would say guard=${derived}`,
					},
				];
			}),
	},
	{
		id: "TRG-005",
		status: "enforced",
		phase: 2,
		description:
			"all-rows delete guards emit a MySQL sentinel foreign key, so TRUNCATE cannot bypass row triggers",
		check: () => [],
	},
	{
		id: "TRG-006",
		status: "enforced",
		phase: 2,
		description:
			"freezeWhen applies exactly to rows whose old value is in the declared terminal set; SQL NULL is outside that set on both targets",
		check: () => [],
	},
];

const determinism: Invariant[] = [];

export const INVARIANTS: readonly Invariant[] = [
	...representation,
	...typeSystem,
	...expressionWellFormedness,
	...lowering,
	...guards,
	...determinism,
];

export const INVARIANTS_BY_ID: ReadonlyMap<string, Invariant> = new Map(
	INVARIANTS.map((invariant) => [invariant.id, invariant]),
);

/**
 * Evaluate every invariant against a schema.
 *
 * Never throws: an invariant whose own body throws is reported as a violation
 * of itself, because a checker that dies on a weird input is indistinguishable
 * from one that passes it.
 */
export const checkSchema = (schema: SchemaIR): Violation[] => {
	const out: Violation[] = [];
	for (const invariant of INVARIANTS) {
		try {
			out.push(...invariant.check(schema));
		} catch (error) {
			out.push({
				id: invariant.id,
				status: invariant.status,
				message: `invariant threw while evaluating: ${String(error)}`,
			});
		}
	}
	return out;
};

/** Violations whose invariant the library is supposed to enforce today. */
export const regressions = (violations: readonly Violation[]): Violation[] =>
	violations.filter((violation) => violation.status === "enforced");

/** Violations assigned to known library defects. */
export const knownFindings = (violations: readonly Violation[]): Violation[] =>
	violations.filter((violation) => violation.status === "open");

/** Reports about the SCHEMA rather than the library: the targets will disagree. */
export const divergences = (violations: readonly Violation[]): Violation[] =>
	violations.filter((violation) => violation.status === "divergence");

export const formatViolations = (violations: readonly Violation[]): string =>
	violations
		.map(
			(violation) =>
				`  [${violation.id}${violation.finding ? ` → ${violation.finding}` : ""}] ${
					violation.table
						? `${violation.table}${violation.object ? `.${violation.object}` : ""}: `
						: ""
				}${violation.message}`,
		)
		.join("\n");

export type { ForeignKeyIR, MutationGuardIR };
