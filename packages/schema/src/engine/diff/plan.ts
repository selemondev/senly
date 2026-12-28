import { toSchemaIR } from "../compiler.js";
import { requiredSessionSQL, stringLiteral } from "../generators/literals.js";
import {
	mysqlEnumDomainChecks,
	renderColumnType,
} from "../generators/mysql-emulation.js";
import type { IndexStatement, NamedStatement } from "../generators/sql.js";
import {
	renderColumn,
	renderDefault,
	renderEnumTypes,
	renderTableSQL,
} from "../generators/sql.js";
import { renderMutationGuard } from "../generators/triggers.js";
import type {
	LiveColumn,
	LiveForeignKey,
	LiveIndex,
	LiveSchema,
	LiveTable,
} from "../introspect/index.js";
import type {
	ColumnIR,
	Dialect,
	ForeignKeyIR,
	SchemaInput,
	TableIR,
} from "../ir.js";
import { ownerKey, REGISTRY_TABLE, registrySQL } from "../registry.js";
import { mysqlForeignKeyTriggerName } from "../validators/derived-names.js";
import {
	quoteIdentifier,
	truncateIdentifier,
} from "../validators/identifiers.js";
import { expectedDefault, liveDefault } from "./defaults.js";
import {
	narrowsPredicate,
	predicateTerms,
	samePredicate,
} from "./predicates.js";

export interface PlannedStatement {
	sql: string;
	table: string;
	kind: "create" | "add-column" | "add-index" | "alter" | "drop" | "registry";
}

/** A change held back: destructive ones until the caller accepts data loss, unsafe ones until the schema changes. */
export interface MigrationRefusal {
	table: string;
	column?: string;
	/** Full sentences that leave out the table and column, which callers print beside them. */
	reason: string;
}

export interface MigrationPlan {
	/** Run in order, one driver call each. */
	statements: PlannedStatement[];
	refusals: MigrationRefusal[];
	/** Session settings the statements assume; run them first on the same connection. Empty when nothing is planned. */
	session: string[];
	upToDate: boolean;
}

export interface DiffSchemaInput {
	/** A compiled schema such as `billing.$schema`, or any input `generateSQL` accepts. */
	schema: unknown;
	/** The connection's current schema, which the planned unqualified DDL targets. */
	live: LiveSchema;
	dialect: Dialect;
	acceptDataLoss?: boolean;
	/** Tables to rename in the database. Each pair must name a rename the plan would otherwise refuse. */
	renames?: ReadonlyArray<{ from: string; to: string }>;
	/** Undeclared tables a migration step drops after this plan, which the plan never reads as the old name of a new table. */
	retiring?: ReadonlyArray<string>;
	/** Undeclared columns a migration step reads and then drops after this plan, which the plan leaves in place. */
	retiringColumns?: ReadonlyArray<{ table: string; column: string }>;
}

/** A rename pair that matches none of the renames a plan refuses. */
export class RenameError extends Error {
	readonly from: string;
	readonly to: string;

	constructor(from: string, to: string, reason: string) {
		super(
			`The rename of "${from}" to "${to}" matches no table this migration refuses to rename: ${reason}.`,
		);
		this.name = "RenameError";
		this.from = from;
		this.to = to;
	}
}

/** Quotes a catalog name, which need not follow the schema's identifier rules. */
const quoteLive = (dialect: Dialect, name: string): string =>
	dialect === "postgres"
		? `"${name.replaceAll('"', '""')}"`
		: `\`${name.replaceAll("`", "``")}\``;

/** The type as the live catalog spells it once the generated DDL has run; see `introspect`. */
const catalogType = (dialect: Dialect, column: ColumnIR): string => {
	const length = column.length ?? 191;
	const precision = column.precision ?? 65;
	const scale = column.scale ?? 30;
	const postgres = dialect === "postgres";
	switch (column.type) {
		case "id":
		case "bigint":
			return "bigint";
		case "uuid":
			return postgres ? "uuid" : "varchar(36)";
		case "string":
			return postgres ? `character varying(${length})` : `varchar(${length})`;
		case "enum":
			if (postgres && column.enumName) {
				return truncateIdentifier(column.enumName);
			}
			if (!postgres && column.enumValues?.length) {
				return `enum(${column.enumValues.map((value) => stringLiteral(dialect, value)).join(",")})`;
			}
			return postgres ? `character varying(${length})` : `varchar(${length})`;
		case "text":
			return "text";
		case "integer":
			return postgres ? "integer" : "int";
		case "boolean":
			return postgres ? "boolean" : "tinyint(1)";
		case "timestamp":
			return postgres ? "timestamp(6) without time zone" : "datetime(6)";
		case "timestamptz":
			return postgres ? "timestamp(6) with time zone" : "datetime(6)";
		case "date":
			return "date";
		case "json":
			return postgres ? "jsonb" : "json";
		case "decimal":
			return postgres
				? `numeric(${precision},${scale})`
				: `decimal(${precision},${scale})`;
	}
	const unhandled: never = column.type;
	throw new Error(`No catalog type for column type "${String(unhandled)}".`);
};

const VARCHAR = /^(?:character varying|varchar)\((\d+)\)$/;
const DECIMAL = /^(?:numeric|decimal)\((\d+),(\d+)\)$/;

const stringLiterals = (text: string): string[] =>
	[...text.matchAll(/'((?:[^']|'')*)'/g)].map((match) =>
		(match[1] ?? "").replaceAll("''", "'"),
	);

const enumLabels = (type: string): string[] | undefined => {
	const body = /^enum\((.*)\)$/s.exec(type)?.[1];
	return body === undefined ? undefined : stringLiterals(body);
};

/** Conversions every existing value survives unchanged. */
const widens = (from: string, to: string): boolean => {
	const fromLength = VARCHAR.exec(from)?.[1];
	if (fromLength !== undefined) {
		const toLength = VARCHAR.exec(to)?.[1];
		if (toLength !== undefined) return Number(toLength) >= Number(fromLength);
		return to === "text";
	}
	if (to === "bigint") {
		return from === "smallint" || from === "integer" || from === "int";
	}
	const fromDecimal = DECIMAL.exec(from);
	const toDecimal = DECIMAL.exec(to);
	if (fromDecimal && toDecimal) {
		const [, fromPrecision, fromScale] = fromDecimal.map(Number);
		const [, toPrecision, toScale] = toDecimal.map(Number);
		return (
			toScale! >= fromScale! &&
			toPrecision! - toScale! >= fromPrecision! - fromScale!
		);
	}
	// MySQL converts ENUM values by label, so keeping every label keeps every row.
	const fromLabels = enumLabels(from);
	const toLabels = enumLabels(to);
	if (fromLabels && toLabels) {
		return fromLabels.every((label) => toLabels.includes(label));
	}
	return false;
};

/** Serial pseudo-types only exist in CREATE; ALTER needs the integer type behind them. */
const postgresAlterType = (column: ColumnIR): string =>
	renderColumnType("postgres", column)
		.replace(/^bigserial$/, "bigint")
		.replace(/^serial$/, "integer");

const sameKey = (live: LiveIndex, expected: IndexStatement): boolean =>
	live.unique === expected.unique &&
	live.columns.length === expected.columns?.length &&
	live.columns.every((column, index) => column === expected.columns?.[index]);

/** Same column names and catalog types; the `senly_` columns MySQL emulation adds are reserved, so they never count. */
const sameColumns = (
	dialect: Dialect,
	table: TableIR,
	live: LiveTable,
): boolean => {
	const declared = Object.values(table.columns);
	const columns = live.columns.filter(
		(column) => !column.name.startsWith("senly_"),
	);
	return (
		columns.length === declared.length &&
		declared.every((column) =>
			columns.some(
				(entry) =>
					entry.name === truncateIdentifier(column.name) &&
					entry.type === catalogType(dialect, column),
			),
		)
	);
};

/** InnoDB checks every key immediately, so RESTRICT and NO ACTION behave the same there. */
const sameForeignKey = (
	dialect: Dialect,
	expected: ForeignKeyIR,
	live: LiveForeignKey,
): boolean => {
	const action = (value: string | undefined) => {
		const spelled = value ?? "no_action";
		return dialect === "mysql" && spelled === "restrict"
			? "no_action"
			: spelled;
	};
	const columns = expected.columns.map((column) =>
		truncateIdentifier(column.name),
	);
	const referenced = expected.references.columns.map((column) =>
		truncateIdentifier(column),
	);
	return (
		live.referencedTable === truncateIdentifier(expected.references.table) &&
		live.columns.join("\u0000") === columns.join("\u0000") &&
		live.referencedColumns.join("\u0000") === referenced.join("\u0000") &&
		action(live.onDelete) === action(expected.onDelete) &&
		action(live.onUpdate) === action(expected.onUpdate)
	);
};

/** Plans `alter type ... add value` for appended or inserted labels; anything else needs a hand-written migration. */
const diffEnumLabels = (
	name: string,
	live: readonly string[],
	expected: readonly string[],
): string[] | undefined => {
	let cursor = 0;
	for (const label of expected) {
		if (label === live[cursor]) cursor += 1;
	}
	if (cursor !== live.length) return undefined;
	const quoted = quoteIdentifier("postgres", name);
	const literal = (label: string) => stringLiteral("postgres", label);
	return expected.flatMap((label, index) => {
		if (live.includes(label)) return [];
		const previous = expected[index - 1];
		if (previous !== undefined) {
			return [
				`alter type ${quoted} add value ${literal(label)} after ${literal(previous)};`,
			];
		}
		const next = expected.find((candidate) => live.includes(candidate));
		return [
			next === undefined
				? `alter type ${quoted} add value ${literal(label)};`
				: `alter type ${quoted} add value ${literal(label)} before ${literal(next)};`,
		];
	});
};

type ObjectKind =
	| "table"
	| "index"
	| "foreign key"
	| "check constraint"
	| "trigger";

/** Object names a database keeps unique across tables, as the refusal states the rule; kinds under one rule share a namespace. */
const SHARED_NAMES: Record<Dialect, Partial<Record<ObjectKind, string>>> = {
	postgres: {
		table: "PostgreSQL table and index names are unique per schema",
		index: "PostgreSQL table and index names are unique per schema",
	},
	// MySQL index names are per table.
	mysql: {
		"foreign key": "MySQL foreign key names are unique per database",
		"check constraint": "MySQL check constraint names are unique per database",
		trigger: "MySQL trigger names are unique per database",
	},
};

const renameTableSQL = (dialect: Dialect, from: string, to: string): string =>
	dialect === "postgres"
		? `ALTER TABLE ${quoteLive(dialect, from)} RENAME TO ${quoteIdentifier(dialect, to)}`
		: `RENAME TABLE ${quoteLive(dialect, from)} TO ${quoteIdentifier(dialect, to)}`;

const CHECK_NOISE = new Set([
	"in",
	"any",
	"all",
	"array",
	"not",
	"like",
	"ilike",
]);

// Catalogs respell a CHECK (casts, ANY(ARRAY[...]) for IN, charset prefixes, quoting), so only the literals, numbers and
// names it mentions are compared; a changed operator alone is not detected, which keeps unchanged checks from replanning.
const checkTokens = (expression: string): Set<string> => {
	const stripped = expression
		.replaceAll(/\\(.)/gs, "$1")
		.replaceAll(/\b_[a-z0-9]+(?=')/gi, "")
		.replaceAll(
			/::\s*[a-z_]+(?:\s+varying|\s+with(?:out)?\s+time\s+zone)?(?:\(\d+(?:,\s*\d+)?\))?(?:\[\])?/gi,
			"",
		);
	const tokens = new Set<string>();
	for (const [, quoted, word] of stripped.matchAll(
		/'((?:[^']|'')*)'|([a-z_][a-z0-9_]*|\d+(?:\.\d+)?)/gi,
	)) {
		if (quoted !== undefined) tokens.add(`'${quoted.replaceAll("''", "'")}`);
		else if (word !== undefined && !CHECK_NOISE.has(word.toLowerCase())) {
			tokens.add(word.toLowerCase());
		}
	}
	return tokens;
};

const sameCheckExpression = (sql: string, definition: string): boolean => {
	const expected = checkTokens(
		sql.replace(/^constraint\s+\S+\s+check\s*/i, ""),
	);
	const live = checkTokens(definition.replace(/^check\s*/i, ""));
	return (
		expected.size === live.size &&
		[...expected].every((token) => live.has(token))
	);
};

const ownerLabel = (key: string): string =>
	key === "app" ? "the application" : `plugin "${key.slice("plugin:".length)}"`;

/** Why a pair is not a rename the plan refuses; null when it is one. */
const renameMismatch = (input: {
	dialect: Dialect;
	from: string;
	to: string;
	table: TableIR | undefined;
	old: LiveTable | undefined;
	declared: ReadonlySet<string>;
	live: ReadonlySet<string>;
	owners: Record<string, string> | undefined;
}): string | null => {
	const { dialect, from, to, table, old, owners } = input;
	if (table === undefined) return `the schema declares no table "${to}"`;
	if (old === undefined) return `the database has no table "${from}"`;
	if (input.declared.has(from)) return `the schema still declares "${from}"`;
	if (input.live.has(to)) return `the database already has a table "${to}"`;
	const recorded = owners?.[from];
	if (recorded !== undefined) {
		return recorded === ownerKey(table.owner)
			? null
			: `Senly recorded "${from}" as belonging to ${ownerLabel(recorded)}, which does not own "${to}"`;
	}
	return sameColumns(dialect, table, old)
		? null
		: `"${from}" and "${to}" have different columns and Senly never recorded "${from}"`;
};

/** Plans the DDL that brings `live` to the compiled schema; destructive changes become refusals unless accepted. */
export const diffSchema = (input: DiffSchemaInput): MigrationPlan => {
	const renames = input.renames ?? [];
	if (renames.length === 0) return planDiff(input);

	const { dialect } = input;
	// SAFETY: toSchemaIR validates whatever it is handed and throws a SchemaError on anything that is not a schema.
	const schema = toSchemaIR(input.schema as SchemaInput);
	const tables = new Map(
		schema.tables.map((table) => [truncateIdentifier(table.name), table]),
	);
	const liveTables = new Map(
		input.live.tables.map((table) => [table.name, table]),
	);
	const declared = new Set(tables.keys());
	const live = new Set(liveTables.keys());
	const owners = input.live.owners;

	const renamed = new Map<string, string>();
	for (const { from, to } of renames) {
		const reason =
			renamed.has(from) || [...renamed.values()].includes(to)
				? "another rename in this migration already names one of them"
				: input.retiring?.includes(from)
					? `a migration step drops "${from}" after this plan`
					: renameMismatch({
							dialect,
							from,
							to,
							table: tables.get(to),
							old: liveTables.get(from),
							declared,
							live,
							owners,
						});
		if (reason !== null) throw new RenameError(from, to, reason);
		renamed.set(from, to);
	}

	const afterRename: LiveSchema = {
		...input.live,
		tables: input.live.tables.map((table) => ({
			...table,
			name: renamed.get(table.name) ?? table.name,
			constraints: table.constraints.map((constraint) => {
				const target = constraint.foreignKey?.referencedTable;
				const moved = target === undefined ? undefined : renamed.get(target);
				return constraint.foreignKey === null || moved === undefined
					? constraint
					: {
							...constraint,
							foreignKey: { ...constraint.foreignKey, referencedTable: moved },
						};
			}),
		})),
	};
	if (owners !== undefined) {
		afterRename.owners = Object.fromEntries(
			Object.entries(owners).filter(([name]) => !renamed.has(name)),
		);
	}

	const plan = planDiff({ ...input, live: afterRename, renames: undefined });
	const renameStatements = [...renamed].map(([from, to]): PlannedStatement => ({
		sql: `${renameTableSQL(dialect, from, to)};`,
		table: to,
		kind: "alter",
	}));
	const registry = quoteIdentifier(dialect, REGISTRY_TABLE);
	const name = quoteIdentifier(dialect, "table_name");
	const forgotten = [...renamed.keys()].flatMap((from): PlannedStatement[] =>
		owners?.[from] === undefined
			? []
			: [
					{
						sql: `delete from ${registry} where ${name} = ${stringLiteral(dialect, from)};`,
						table: REGISTRY_TABLE,
						kind: "registry",
					},
				],
	);
	return {
		...plan,
		statements: [...renameStatements, ...plan.statements, ...forgotten],
		session:
			plan.session.length > 0 ? plan.session : requiredSessionSQL(dialect),
		upToDate: false,
	};
};

const planDiff = (input: DiffSchemaInput): MigrationPlan => {
	const { dialect, acceptDataLoss = false } = input;
	// SAFETY: toSchemaIR validates whatever it is handed and throws a SchemaError on anything that is not a schema.
	const schema = toSchemaIR(input.schema as SchemaInput);
	const liveTables = new Map(
		input.live.tables.map((table) => [table.name, table]),
	);
	const liveEnums = new Map(
		input.live.enums.map((entry) => [entry.name, entry.labels]),
	);
	// MySQL trigger names are unique per database, and referential triggers sit on the parent table.
	const liveTriggers = new Set(
		input.live.tables.flatMap((table) => table.triggers),
	);
	const declared = new Set(
		schema.tables.map((table) => truncateIdentifier(table.name)),
	);
	const sharedNames = new Map<
		string,
		Map<string, { table: string; kind: ObjectKind }>
	>();
	const remember = (kind: ObjectKind, name: string, table: string): void => {
		const rule = SHARED_NAMES[dialect][kind];
		if (!rule) return;
		const names = sharedNames.get(rule) ?? new Map();
		names.set(name, { table, kind });
		sharedNames.set(rule, names);
	};
	for (const table of input.live.tables) {
		remember("table", table.name, table.name);
		for (const index of table.indexes) {
			remember("index", index.name, table.name);
		}
		for (const constraint of table.constraints) {
			if (constraint.kind === "foreign-key") {
				remember("foreign key", constraint.name, table.name);
			}
			if (constraint.kind === "check") {
				remember("check constraint", constraint.name, table.name);
			}
		}
		for (const trigger of table.triggers) {
			remember("trigger", trigger, table.name);
		}
	}
	// DDL reusing a name another table holds fails in the database. Refusing names both objects; renaming or dropping
	// the other one here could break whatever still relies on it, and a clash on a new table usually means a rename
	// the database has not seen.
	const clash = (
		kind: ObjectKind,
		name: string,
		table: string,
	): MigrationRefusal | undefined => {
		const rule = SHARED_NAMES[dialect][kind];
		const holder = rule ? sharedNames.get(rule)?.get(name) : undefined;
		if (
			!rule ||
			!holder ||
			(holder.kind !== "table" && holder.table === table)
		) {
			return undefined;
		}
		const owner =
			holder.kind === "table"
				? "a table"
				: `${holder.kind === "index" ? "an" : "a"} ${holder.kind} on "${holder.table}"`;
		const fix =
			holder.kind === "table"
				? `Rename the ${kind} in the schema.`
				: !liveTables.has(table) &&
					  kind !== "table" &&
					  !declared.has(holder.table)
					? `If this table replaces "${holder.table}", rename "${holder.table}" in the database instead; otherwise rename the ${kind} in the schema.`
					: `Rename the ${kind} in the schema, or rename or drop the one in the database.`;
		return {
			table,
			reason: `The ${kind} "${name}" cannot be created: "${name}" already names ${owner}, and ${rule}. ${fix}`,
		};
	};

	const enums: PlannedStatement[] = [];
	const statements: PlannedStatement[] = [];
	// Cross-table DDL waits until every table exists, in generateSQL's order: keys, then triggers.
	const foreignKeys: PlannedStatement[] = [];
	const triggers: PlannedStatement[] = [];
	const guards: PlannedStatement[] = [];
	const refusals: MigrationRefusal[] = [];

	const enumOwners = new Map<string, string>();
	for (const table of schema.tables) {
		for (const column of Object.values(table.columns)) {
			if (!column.enumName) continue;
			const name = truncateIdentifier(column.enumName);
			if (!enumOwners.has(name)) {
				enumOwners.set(name, truncateIdentifier(table.name));
			}
		}
	}
	for (const entry of renderEnumTypes(dialect, schema.tables)) {
		const table = enumOwners.get(entry.name) ?? "";
		const labels = liveEnums.get(entry.name);
		if (labels === undefined) {
			enums.push({ sql: entry.sql, table, kind: "create" });
			continue;
		}
		const added = diffEnumLabels(entry.name, labels, entry.labels);
		if (added === undefined) {
			refusals.push({
				table,
				reason: `Enum type "${entry.name}" has labels (${labels.join(", ")}) in the database and (${entry.labels.join(", ")}) in the schema. Removing or reordering labels needs a hand-written migration.`,
			});
			continue;
		}
		for (const sql of added) enums.push({ sql, table, kind: "alter" });
	}

	const tables = schema.tables.map((table) => {
		const name = truncateIdentifier(table.name);
		return {
			table,
			name,
			rendered: renderTableSQL(dialect, table),
			live: liveTables.get(name),
		};
	});
	const seededTables = new Set(
		tables
			.filter(({ rendered }) => rendered.initialRows.length > 0)
			.map(({ name }) => name),
	);
	const owners = input.live.owners;
	const retiring = new Set(input.retiring);
	const undeclared = input.live.tables.filter(
		(table) => !declared.has(table.name) && !retiring.has(table.name),
	);
	const renameSQL = (from: string, to: string): string =>
		renameTableSQL(dialect, from, to);
	const renamesOf = (table: TableIR, name: string): MigrationRefusal[] => {
		const key = ownerKey(table.owner);
		return undeclared.flatMap((old): MigrationRefusal[] => {
			const recorded = owners?.[old.name];
			if (recorded !== undefined) {
				return recorded === key
					? [
							{
								table: name,
								reason: `"${old.name}" in the database belongs to ${ownerLabel(recorded)}, which no longer declares it and would get "${name}" created empty, so this looks like a rename. Rename the table by hand with ${renameSQL(old.name, name)}; or, if nothing uses "${old.name}", drop it by hand.`,
							},
						]
					: [];
			}
			return sameColumns(dialect, table, old)
				? [
						{
							table: name,
							reason: `"${old.name}" in the database has the same columns as "${name}", which this migration would create empty, so this looks like a rename. Rename the table by hand with ${renameSQL(old.name, name)}; or, if nothing uses "${old.name}", drop it by hand.`,
						},
					]
				: [];
		});
	};
	// A new table is created whole or not at all, so one clash holds all of it and every key pointing at it.
	const heldTables = new Map<string, MigrationRefusal[]>();
	for (const { table, name, rendered, live } of tables) {
		if (live) continue;
		const renames = renamesOf(table, name);
		const named: [ObjectKind, readonly NamedStatement[]][] = [
			["index", rendered.indexes],
			["check constraint", rendered.checks],
			["foreign key", rendered.foreignKeys],
			["trigger", rendered.triggers],
		];
		const clashes = [
			clash("table", name, name),
			...named.flatMap(([kind, entries]) =>
				entries.map((entry) => clash(kind, entry.name, name)),
			),
		].filter((entry) => entry !== undefined);
		const reasons = [...renames, ...clashes];
		if (reasons.length > 0) heldTables.set(name, reasons);
	}
	// A new table keyed to a held one would start without that key, open to rows that reference nothing.
	for (let grew = true; grew;) {
		grew = false;
		for (const { table, name, live } of tables) {
			if (live || heldTables.has(name)) continue;
			const key = table.foreignKeys.find((foreignKey) =>
				heldTables.has(truncateIdentifier(foreignKey.references.table)),
			);
			if (!key) continue;
			heldTables.set(name, [
				{
					table: name,
					reason: `Foreign key "${truncateIdentifier(key.name)}" references "${truncateIdentifier(key.references.table)}", which cannot be created yet, so this table waits for it.`,
				},
			]);
			grew = true;
		}
	}

	for (const { table, name, rendered, live } of tables) {
		const quotedTable = quoteIdentifier(dialect, name);
		const guard = renderMutationGuard(dialect, table);
		const planned =
			(kind: PlannedStatement["kind"]) =>
			(sql: string): PlannedStatement => ({ sql, table: name, kind });

		if (!live) {
			const reasons = heldTables.get(name);
			if (reasons) {
				refusals.push(...reasons);
				continue;
			}
			statements.push(
				...[
					rendered.create,
					...rendered.initialRows,
					...rendered.columns.map((entry) => entry.sql),
					...rendered.indexes.map((entry) => entry.sql),
				].map(planned("create")),
			);
			foreignKeys.push(
				...rendered.foreignKeys
					.map((entry) => entry.sql)
					.map(planned("create")),
			);
			triggers.push(
				...rendered.triggers.map((entry) => entry.sql).map(planned("create")),
			);
			guards.push(...guard.statements.map(planned("create")));
			continue;
		}

		// Keys this table cannot get yet, with the MySQL triggers that carry their actions.
		const heldKeys = new Set<string>();
		const heldTriggers = new Set<string>();
		const hold = (foreignKey: ForeignKeyIR, entry: NamedStatement): void => {
			heldKeys.add(entry.name);
			if (dialect !== "mysql") return;
			for (const operation of ["delete", "update"] as const) {
				heldTriggers.add(
					truncateIdentifier(
						mysqlForeignKeyTriggerName(table.name, foreignKey.name, operation),
					),
				);
			}
		};
		for (const [position, foreignKey] of table.foreignKeys.entries()) {
			const entry = rendered.foreignKeys[position];
			const target = truncateIdentifier(foreignKey.references.table);
			if (entry && heldTables.has(target)) hold(foreignKey, entry);
		}

		const changes = diffColumns(dialect, table, live, acceptDataLoss);
		// DDL naming a refused column would fail without it, so it waits with the column.
		const held = [...changes.refused].map((column) =>
			quoteIdentifier(dialect, column),
		);
		const ready = (sql: string): boolean =>
			!held.some((column) => sql.includes(column));

		const liveColumns = new Set(live.columns.map((column) => column.name));
		// Foreign key names are author-chosen and survive a change of columns, target or actions, so the shape decides.
		const replacedKeys = new Set<string>();
		const replacedTriggers = new Set<string>();
		for (const [position, foreignKey] of table.foreignKeys.entries()) {
			const entry = rendered.foreignKeys[position];
			if (!entry || !ready(entry.sql)) continue;
			const current = live.constraints.find(
				(constraint) => constraint.name === entry.name,
			)?.foreignKey;
			const target = truncateIdentifier(foreignKey.references.table);
			// A table this plan creates starts empty, so stored values would reference nothing and both databases reject
			// the key, after any old one is dropped. The plan can't see rows, so columns that may hold values refuse it.
			const stored = foreignKey.columns.every((reference) => {
				if (liveColumns.has(truncateIdentifier(reference.name))) return true;
				const column = Object.values(table.columns).find(
					(entry) => entry.name === reference.name,
				);
				return column !== undefined && hasDefault(column);
			});
			if (
				!liveTables.has(target) &&
				stored &&
				(current || !seededTables.has(target))
			) {
				const columns = foreignKey.columns
					.map((reference) => `"${truncateIdentifier(reference.name)}"`)
					.join(", ");
				refusals.push({
					table: name,
					reason: current
						? `Foreign key "${entry.name}" references "${current.referencedTable}" in the database and "${target}" in the schema, and "${target}" would be created empty, so the stored ${columns} values would point at rows that do not exist. If "${target}" replaces "${current.referencedTable}", rename "${current.referencedTable}" to "${target}" in the database first.`
						: `Foreign key "${entry.name}" would reference "${target}", which this migration creates empty, so the stored ${columns} values would point at rows that do not exist. Migrate "${target}" without this key and fill it first.`,
				});
				hold(foreignKey, entry);
				continue;
			}
			if (heldKeys.has(entry.name)) continue;
			if (!current) {
				const refusal = clash("foreign key", entry.name, name);
				if (refusal) {
					refusals.push(refusal);
					hold(foreignKey, entry);
				}
				continue;
			}
			if (sameForeignKey(dialect, foreignKey, current)) continue;
			replacedKeys.add(entry.name);
			if (dialect === "mysql") {
				for (const operation of ["delete", "update"] as const) {
					const trigger = truncateIdentifier(
						mysqlForeignKeyTriggerName(table.name, foreignKey.name, operation),
					);
					replacedTriggers.add(trigger);
					if (!liveTriggers.has(trigger)) continue;
					statements.push(
						planned("drop")(`drop trigger ${quoteLive(dialect, trigger)};`),
					);
				}
			}
			statements.push(
				planned("drop")(
					dialect === "postgres"
						? `alter table ${quotedTable} drop constraint ${quoteLive(dialect, entry.name)};`
						: `alter table ${quotedTable} drop foreign key ${quoteLive(dialect, entry.name)};`,
				),
			);
		}

		// A MySQL enum CHECK keeps its name when labels change; only the labels it lists show it is stale.
		const staleChecks = new Set<string>();
		if (dialect === "mysql") {
			const refusedColumns = new Set(
				changes.refusals.map((entry) => entry.column),
			);
			for (const check of mysqlEnumDomainChecks(table)) {
				const checkName = truncateIdentifier(check.name);
				const definition = live.constraints.find(
					(entry) => entry.name === checkName,
				)?.definition;
				if (
					definition == null ||
					refusedColumns.has(truncateIdentifier(check.column))
				) {
					continue;
				}
				const expected =
					Object.values(table.columns).find(
						(column) => column.name === check.column,
					)?.enumValues ?? [];
				// CHECK_CLAUSE backslash-escapes the clause once more; under NO_BACKSLASH_ESCAPES what remains is
				// enforced as written. Labels holding a quote or backslash are generated as hex.
				const listed = [
					...definition
						.replaceAll(/\\(.)/gs, "$1")
						.matchAll(/'((?:[^']|'')*)'|\b0x([0-9a-f]*)/gis),
				].map(([, quoted, hex]) =>
					hex === undefined
						? (quoted ?? "").replaceAll("''", "'")
						: new TextDecoder().decode(
								Uint8Array.from(hex.match(/../g) ?? [], (byte) =>
									Number.parseInt(byte, 16),
								),
							),
				);
				if (
					listed.length === expected.length &&
					expected.every((label) => listed.includes(label))
				) {
					continue;
				}
				staleChecks.add(checkName);
				statements.push(
					planned("alter")(
						`alter table ${quotedTable} drop check ${quoteLive(dialect, checkName)};`,
					),
				);
			}
		}
		statements.push(...changes.statements);
		refusals.push(...changes.refusals);

		const liveConstraints = new Set(
			live.constraints.map((entry) => entry.name),
		);
		for (const column of rendered.columns) {
			if (liveColumns.has(column.name)) continue;
			if (!ready(column.sql)) {
				held.push(quoteIdentifier(dialect, column.name));
				continue;
			}
			statements.push(planned("add-column")(column.sql));
		}
		const authoredChecks = new Set(
			table.checks.map((check) => truncateIdentifier(check.name)),
		);
		const dropCheck = (checkName: string): PlannedStatement =>
			planned("drop")(
				dialect === "postgres"
					? `alter table ${quotedTable} drop constraint ${quoteLive(dialect, checkName)};`
					: `alter table ${quotedTable} drop check ${quoteLive(dialect, checkName)};`,
			);
		const renderedChecks = new Set(rendered.checks.map((check) => check.name));
		const managed = ownerKey(table.owner) !== null;
		for (const constraint of live.constraints) {
			if (
				constraint.kind !== "check" ||
				renderedChecks.has(constraint.name) ||
				!managed
			) {
				continue;
			}
			statements.push(dropCheck(constraint.name));
		}
		for (const check of rendered.checks) {
			const current = live.constraints.find(
				(entry) => entry.kind === "check" && entry.name === check.name,
			);
			if (
				current?.definition != null &&
				authoredChecks.has(check.name) &&
				!staleChecks.has(check.name) &&
				ready(check.sql) &&
				!sameCheckExpression(check.sql, current.definition)
			) {
				staleChecks.add(check.name);
				statements.push(dropCheck(check.name));
			}
			const present =
				liveConstraints.has(check.name) && !staleChecks.has(check.name);
			if (present || !ready(check.sql)) continue;
			const refusal = clash("check constraint", check.name, name);
			if (refusal) {
				refusals.push(refusal);
				continue;
			}
			statements.push(
				planned("alter")(`alter table ${quotedTable} add ${check.sql};`),
			);
		}

		for (const column of Object.values(table.columns)) {
			const columnName = truncateIdentifier(column.name);
			if (
				!column.unique ||
				changes.added.has(columnName) ||
				changes.refused.has(columnName)
			) {
				continue;
			}
			// PostgreSQL names an inline unique `<table>_<column>_key`, MySQL after the column.
			const constraint = truncateIdentifier(
				dialect === "postgres" ? `${name}_${columnName}_key` : columnName,
			);
			const present =
				liveConstraints.has(constraint) ||
				live.indexes.some(
					(index) =>
						index.unique &&
						index.columns.length === 1 &&
						index.columns[0] === columnName,
				);
			if (present) continue;
			const refusal = clash("index", constraint, name);
			if (refusal) {
				refusals.push(refusal);
				continue;
			}
			const quotedName = quoteIdentifier(dialect, constraint);
			const quotedColumn = quoteIdentifier(dialect, columnName);
			statements.push(
				planned("add-index")(
					dialect === "postgres"
						? `alter table ${quotedTable} add constraint ${quotedName} unique (${quotedColumn});`
						: `create unique index ${quotedName} on ${quotedTable} (${quotedColumn});`,
				),
			);
		}

		for (const index of rendered.indexes) {
			if (!ready(index.sql)) continue;
			const current = live.indexes.find((entry) => entry.name === index.name);
			if (!current) {
				const refusal = clash("index", index.name, name);
				if (refusal) refusals.push(refusal);
				else statements.push(planned("add-index")(index.sql));
				continue;
			}
			if (!index.columns) continue;
			const liveTerms = predicateTerms(dialect, current.predicate, true);
			const expectedTerms = predicateTerms(dialect, index.predicate, false);
			const keyChanged = !sameKey(current, index);
			const predicateChanged = !samePredicate(liveTerms, expectedTerms);
			if (!keyChanged && !predicateChanged) continue;
			// A unique key only holds for existing rows if it keeps every column of an old unique key
			// and every condition of an old predicate.
			const stricter =
				index.unique &&
				!(
					current.unique &&
					current.columns.every((column) => index.columns?.includes(column)) &&
					narrowsPredicate(liveTerms, expectedTerms)
				);
			if (stricter && !acceptDataLoss) {
				refusals.push({
					table: name,
					reason: `Index "${index.name}" becomes a stricter unique key (${index.columns.join(", ")}${index.predicate ? ` where ${index.predicate}` : ""}). Rows that repeat those values would block it.`,
				});
				continue;
			}
			const quotedIndex = quoteLive(dialect, current.name);
			if (dialect === "mysql" && predicateChanged && index.predicateColumn) {
				const predicateColumn = rendered.columns.find(
					(column) => column.name === index.predicateColumn,
				);
				if (predicateColumn && liveColumns.has(predicateColumn.name)) {
					// Changing a stored generated column's expression rebuilds the keys on it in the same statement.
					statements.push(
						planned("alter")(
							predicateColumn.sql.replace(" add column ", " modify column "),
						),
					);
					if (!keyChanged) continue;
				}
			}
			if (dialect === "postgres") {
				statements.push(
					planned("drop")(`drop index ${quotedIndex};`),
					planned("add-index")(index.sql),
				);
				continue;
			}
			// MySQL commits each DDL statement, so the new key is built first and a failed build keeps the old one.
			const quotedName = quoteIdentifier(dialect, index.name);
			const temporary = quoteIdentifier(
				dialect,
				truncateIdentifier(`senly_new_${index.name}`),
			);
			statements.push(
				planned("add-index")(
					index.sql.replace(`index ${quotedName} on`, `index ${temporary} on`),
				),
				planned("drop")(`drop index ${quotedIndex} on ${quotedTable};`),
				planned("alter")(
					`alter table ${quotedTable} rename index ${temporary} to ${quotedName};`,
				),
			);
		}

		const expected = new Set([
			...Object.values(table.columns).map((column) =>
				truncateIdentifier(column.name),
			),
			...rendered.columns.map((column) => column.name),
		]);
		const retiringColumns = new Set(
			input.retiringColumns
				?.filter((entry) => truncateIdentifier(entry.table) === name)
				.map((entry) => truncateIdentifier(entry.column)),
		);
		for (const column of live.columns) {
			if (expected.has(column.name) || retiringColumns.has(column.name))
				continue;
			if (!acceptDataLoss && !column.name.startsWith("senly_")) {
				refusals.push({
					table: name,
					column: column.name,
					reason:
						"The column exists in the database but not in the schema. Dropping it deletes the data it holds.",
				});
				continue;
			}
			statements.push(
				planned("drop")(
					`alter table ${quotedTable} drop column ${quoteLive(dialect, column.name)};`,
				),
			);
		}

		foreignKeys.push(
			...rendered.foreignKeys
				.filter(
					(entry) =>
						(!liveConstraints.has(entry.name) ||
							replacedKeys.has(entry.name)) &&
						!heldKeys.has(entry.name) &&
						ready(entry.sql),
				)
				.map((entry) => planned("alter")(entry.sql)),
		);
		triggers.push(
			...rendered.triggers
				.filter(
					(entry) =>
						(!liveTriggers.has(entry.name) ||
							replacedTriggers.has(entry.name)) &&
						!heldTriggers.has(entry.name) &&
						ready(entry.sql),
				)
				.map((entry) => planned("alter")(entry.sql)),
		);
		// Guard DDL drops and recreates its objects, so a partly installed guard is reinstalled whole.
		const guardMissing =
			guard.triggers.some((trigger) => !live.triggers.includes(trigger)) ||
			guard.tables.some((sentinel) => !liveTables.has(sentinel));
		const guardChanged = Object.entries(guard.bodies).some(
			([trigger, body]) => {
				const installed = live.triggerBodies?.[trigger];
				return (
					installed !== undefined &&
					installed.replace(/\s+/g, " ").trim() !==
						body.replace(/\s+/g, " ").trim()
				);
			},
		);
		if ((guardMissing || guardChanged) && guard.statements.every(ready)) {
			guards.push(...guard.statements.map(planned("alter")));
		}
	}

	const changes = [
		...enums,
		...statements,
		...foreignKeys,
		...triggers,
		...guards,
	];
	const recorded = schema.tables.filter(
		(table) => !heldTables.has(truncateIdentifier(table.name)),
	);
	const registryStale = recorded.some((table) => {
		const key = ownerKey(table.owner);
		return key !== null && owners?.[truncateIdentifier(table.name)] !== key;
	});
	const ordered =
		changes.length > 0 || registryStale
			? [
					...changes,
					...registrySQL(dialect, recorded).map((sql): PlannedStatement => ({
						sql,
						table: REGISTRY_TABLE,
						kind: "registry",
					})),
				]
			: changes;
	return {
		statements: ordered,
		refusals,
		session: ordered.length > 0 ? requiredSessionSQL(dialect) : [],
		upToDate: ordered.length === 0 && refusals.length === 0,
	};
};

interface ColumnChanges {
	statements: PlannedStatement[];
	refusals: MigrationRefusal[];
	/** Columns this plan adds, whose inline constraints come with them. */
	added: Set<string>;
	/** Missing columns held back; whatever names them waits too. */
	refused: Set<string>;
}

const hasDefault = (column: ColumnIR): boolean =>
	column.default !== undefined &&
	!(column.default.kind === "literal" && column.default.value === null);

const diffColumns = (
	dialect: Dialect,
	table: TableIR,
	live: LiveTable,
	acceptDataLoss: boolean,
): ColumnChanges => {
	const name = truncateIdentifier(table.name);
	const quotedTable = quoteIdentifier(dialect, name);
	const liveColumns = new Map(
		live.columns.map((column) => [column.name, column]),
	);
	const declared = Object.values(table.columns);
	const composite = declared.filter((column) => column.primaryKey).length > 1;
	const statements: PlannedStatement[] = [];
	const refusals: MigrationRefusal[] = [];
	const added = new Set<string>();
	const refused = new Set<string>();
	const alter = (sql: string) =>
		statements.push({ sql, table: name, kind: "alter" });

	for (const column of declared) {
		const columnName = truncateIdentifier(column.name);
		const generatedKey = column.autoIncrement || column.type === "id";
		const current: LiveColumn | undefined = liveColumns.get(columnName);
		if (!current) {
			// Existing rows have no value for it: PostgreSQL rejects the add, MySQL backfills a made-up one.
			if (!column.nullable && !hasDefault(column) && !generatedKey) {
				refused.add(columnName);
				refusals.push({
					table: name,
					column: columnName,
					reason:
						"Adds a required column without a default. Give it a default or make it nullable first.",
				});
				continue;
			}
			added.add(columnName);
			statements.push({
				sql: `alter table ${quotedTable} add column ${renderColumn(dialect, column, composite)};`,
				table: name,
				kind: "add-column",
			});
			continue;
		}

		const expectedType = catalogType(dialect, column);
		const retype = expectedType !== current.type;
		const retypeIsLossy = retype && !widens(current.type, expectedType);
		const tighten = current.nullable && !column.nullable;
		const relax = !current.nullable && column.nullable;
		// Sequences and AUTO_INCREMENT own the default of a generated key.
		const wanted = expectedDefault(column);
		const found = liveDefault(dialect, column, current.default);
		const redefault = !generatedKey && wanted.value !== found.value;
		const redefaultIsUnsure = redefault && !(wanted.reliable && found.reliable);

		if (retypeIsLossy && !acceptDataLoss) {
			refusals.push({
				table: name,
				column: columnName,
				reason: `The database has ${current.type} and the schema has ${expectedType}. Converting it can lose or reject existing values.`,
			});
		}
		if (tighten && !acceptDataLoss) {
			refusals.push({
				table: name,
				column: columnName,
				reason:
					"The database allows empty values but the schema requires one. Rows without a value would block the change.",
			});
		}
		if (redefaultIsUnsure && !acceptDataLoss) {
			refusals.push({
				table: name,
				column: columnName,
				reason: `The database default ${current.default ?? "none"} could not be matched to the schema's default. Check it by hand.`,
			});
		}

		const quotedColumn = quoteIdentifier(dialect, columnName);
		if (dialect === "mysql") {
			// MODIFY restates the whole definition, so it waits until every part of the change is allowed.
			const blocked =
				(retypeIsLossy || tighten || redefaultIsUnsure) && !acceptDataLoss;
			if ((retype || tighten || relax || redefault) && !blocked) {
				alter(
					`alter table ${quotedTable} modify column ${renderColumn(dialect, { ...column, primaryKey: false, unique: false })};`,
				);
			}
			continue;
		}
		if (retype && (!retypeIsLossy || acceptDataLoss)) {
			const type = postgresAlterType(column);
			alter(
				`alter table ${quotedTable} alter column ${quotedColumn} type ${type} using ${quotedColumn}::${type.replace(/ collate .*$/, "")};`,
			);
		}
		if (redefault && (!redefaultIsUnsure || acceptDataLoss)) {
			alter(
				column.default && hasDefault(column)
					? `alter table ${quotedTable} alter column ${quotedColumn} set default ${renderDefault(dialect, column.default, column)};`
					: `alter table ${quotedTable} alter column ${quotedColumn} drop default;`,
			);
		}
		if (tighten && acceptDataLoss) {
			alter(
				`alter table ${quotedTable} alter column ${quotedColumn} set not null;`,
			);
		}
		if (relax) {
			alter(
				`alter table ${quotedTable} alter column ${quotedColumn} drop not null;`,
			);
		}
	}
	return { statements, refusals, added, refused };
};
