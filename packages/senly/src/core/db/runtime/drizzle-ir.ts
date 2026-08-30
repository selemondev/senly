// The Drizzle compile target of the Portable Schema.
//
// This IR is *derived*, never authored: `toDrizzleIR()` lowers the canonical
// Schema IR from `@senly/schema/engine` into the flat, serialisable shape
// Senly's runtime layer compiles into executable Drizzle objects. The
// canonical IR remains the single source of truth for schema representation.

import type {
	ColumnIR as CanonicalColumnIR,
	ReferentialAction as CanonicalReferentialAction,
	TableIR as CanonicalTableIR,
	Dialect,
	SchemaInput,
	SchemaIssue,
} from "@senly/schema/engine";
import {
	renderExpression,
	SchemaError,
	toSchemaIR,
} from "@senly/schema/engine";

// IR Version — bump when the IR shape changes in a breaking way
export const IR_VERSION = 2;

export type ColumnType =
	| "uuid"
	| "string"
	| "text"
	| "boolean"
	| "integer"
	| "bigint"
	| "decimal"
	| "float"
	| "timestamp"
	| "timestamptz"
	| "date"
	| "json"
	| "enum";

export type PortableDefault = string | number | boolean | null;

/** A structured (object/array) default for a `json` column. */
export interface JsonDefault {
	readonly kind: "json";
	readonly value: unknown;
}

export type ReferentialAction =
	| "cascade"
	| "restrict"
	| "set null"
	| "no action";

export interface ForeignKeyRef {
	readonly table: string;
	readonly column: string;
	readonly onDelete: ReferentialAction | null;
	readonly onUpdate: ReferentialAction | null;
}

export interface CheckConstraint {
	readonly name: string;
	/** Dialect-rendered SQL predicate. */
	readonly expression: string;
}

export interface ColumnIR {
	readonly name: string;
	readonly type: ColumnType;
	readonly primaryKey: boolean;
	readonly notNull: boolean;
	readonly unique: boolean;
	readonly autoIncrement: boolean;
	/** PostgreSQL array column (MySQL lowers arrays to `json`). */
	readonly array: boolean;
	readonly default: PortableDefault | JsonDefault | null;
	readonly defaultNow: boolean;
	/** Application-generated value on insert (e.g. UUIDv7 primary keys). */
	readonly generated: "uuidv7" | null;
	/** Set the column to the current time on every update, application-side. */
	readonly onUpdateNow: boolean;
	readonly length: number | null;
	readonly precision: number | null;
	readonly scale: number | null;
	readonly enumName: string | null;
	readonly enumValues: readonly string[] | null;
	readonly references: ForeignKeyRef | null;
	readonly checks: readonly CheckConstraint[];
}

export interface IndexIR {
	readonly name: string;
	readonly columns: readonly string[];
	readonly unique: boolean;
	/**
	 * Dialect-rendered partial-index predicate (PostgreSQL `WHERE`). MySQL DDL
	 * lowers predicate uniques differently (generated predicate column); at
	 * runtime the predicate carries no query-composition behavior.
	 */
	readonly where: string | null;
}

export interface UniqueConstraintIR {
	readonly name: string;
	readonly columns: readonly string[];
}

export interface TableIR {
	readonly tableName: string;
	readonly columns: readonly ColumnIR[];
	readonly indexes: readonly IndexIR[];
	readonly uniqueConstraints: readonly UniqueConstraintIR[];
	readonly checks: readonly CheckConstraint[];
	readonly source: "base" | "plugin";
	readonly pluginName: string | null;
}

export interface PluginMeta {
	readonly name: string;
	readonly dependsOn: readonly string[];
}

export interface SchemaIR {
	readonly irVersion: number;
	readonly tables: Record<string, TableIR>;
	readonly plugins: readonly PluginMeta[];
}

// --- toDrizzleIR — lower the canonical IR to the Drizzle compile target -----

export interface ToDrizzleIROptions {
	/** Target dialect; check/predicate expressions are rendered against it. */
	dialect: Dialect;
}

const issue = (
	code: string,
	message: string,
	table?: string,
	column?: string,
): SchemaIssue => ({ level: "error", code, message, table, column });

const fail = (
	code: string,
	message: string,
	table?: string,
	column?: string,
): never => {
	throw new SchemaError([issue(code, message, table, column)]);
};

const referentialAction = (
	action: CanonicalReferentialAction | undefined,
): ReferentialAction | null => {
	if (!action) return null;
	if (action === "set_null") return "set null";
	if (action === "no_action") return "no action";
	return action;
};

const columnType = (
	column: CanonicalColumnIR,
): { type: ColumnType; autoIncrement: boolean } => {
	const base = column.array ? column.array.elementType : column.type;
	switch (base) {
		case "id":
			return { type: "bigint", autoIncrement: true };
		case "json":
			return { type: "json", autoIncrement: column.autoIncrement };
		default:
			return { type: base, autoIncrement: column.autoIncrement };
	}
};

const columnDefault = (
	table: CanonicalTableIR,
	column: CanonicalColumnIR,
): { default: PortableDefault | JsonDefault | null; defaultNow: boolean } => {
	const value = column.default;
	if (!value) return { default: null, defaultNow: false };
	if (value.kind === "now") return { default: null, defaultNow: true };
	if (value.kind === "json") {
		return { default: { kind: "json", value: value.value }, defaultNow: false };
	}
	if (typeof value.value === "bigint") {
		if (
			value.value > BigInt(Number.MAX_SAFE_INTEGER) ||
			value.value < BigInt(Number.MIN_SAFE_INTEGER)
		) {
			fail(
				"DRIZZLE_IR_UNSAFE_BIGINT_DEFAULT",
				`Default of column "${column.name}" exceeds the safe integer range.`,
				table.name,
				column.name,
			);
		}
		return { default: Number(value.value), defaultNow: false };
	}
	return { default: value.value, defaultNow: false };
};

const toDrizzleColumn = (
	table: CanonicalTableIR,
	column: CanonicalColumnIR,
	references: ForeignKeyRef | null,
): ColumnIR => {
	const { type, autoIncrement } = columnType(column);
	const { default: defaultValue, defaultNow } = columnDefault(table, column);
	return {
		name: column.name,
		type,
		primaryKey: column.primaryKey,
		notNull: !column.nullable,
		unique: column.unique,
		autoIncrement,
		array: Boolean(column.array),
		default: defaultValue,
		defaultNow,
		generated: column.generated?.kind === "uuidv7" ? "uuidv7" : null,
		onUpdateNow: column.onUpdate?.kind === "runtime_now",
		length:
			column.length ?? (type === "string" && !column.enumValues ? 191 : null),
		precision: type === "decimal" ? (column.precision ?? 65) : null,
		scale: type === "decimal" ? (column.scale ?? 30) : null,
		enumName: column.enumName ?? null,
		enumValues: column.enumValues ?? null,
		references,
		checks: [],
	};
};

const toDrizzleTable = (dialect: Dialect, table: CanonicalTableIR): TableIR => {
	const referencesByColumn = new Map<string, ForeignKeyRef>();
	for (const foreignKey of table.foreignKeys) {
		const [localColumn] = foreignKey.columns;
		const [targetColumn] = foreignKey.references.columns;
		if (
			!localColumn ||
			!targetColumn ||
			foreignKey.columns.length !== 1 ||
			foreignKey.references.columns.length !== 1
		) {
			fail(
				"DRIZZLE_IR_COMPOSITE_FOREIGN_KEY",
				`Foreign key "${foreignKey.name}" is composite; the Drizzle compile target supports single-column foreign keys only.`,
				table.name,
			);
		}
		const local = localColumn!.name;
		if (referencesByColumn.has(local)) {
			fail(
				"DRIZZLE_IR_DUPLICATE_FOREIGN_KEY",
				`Column "${local}" carries more than one foreign key.`,
				table.name,
				local,
			);
		}
		referencesByColumn.set(local, {
			table: foreignKey.references.table,
			column: targetColumn!,
			onDelete: referentialAction(foreignKey.onDelete),
			onUpdate: referentialAction(foreignKey.onUpdate),
		});
	}

	const indexes: IndexIR[] = [];
	for (const index of table.indexes) {
		if (index.expressions?.length) {
			fail(
				"DRIZZLE_IR_EXPRESSION_INDEX",
				`Index "${index.name}" uses expression parts, which are not portable.`,
				table.name,
			);
		}
		indexes.push({
			name: index.name,
			columns: index.columns.map((column) => column.name),
			unique: false,
			where: index.where ? renderExpression(dialect, index.where) : null,
		});
	}

	const uniqueConstraints: UniqueConstraintIR[] = [];
	for (const unique of table.uniques) {
		if (unique.expressions?.length) {
			fail(
				"DRIZZLE_IR_EXPRESSION_INDEX",
				`Unique "${unique.name}" uses expression parts, which are not portable.`,
				table.name,
			);
		}
		if (unique.where) {
			indexes.push({
				name: unique.name,
				columns: unique.columns.map((column) => column.name),
				unique: true,
				where: renderExpression(dialect, unique.where),
			});
		} else {
			uniqueConstraints.push({
				name: unique.name,
				columns: unique.columns.map((column) => column.name),
			});
		}
	}

	const owner = table.owner;
	const fromPlugin =
		owner?.kind === "plugin" || owner?.kind === "orphaned_plugin";

	return {
		tableName: table.name,
		columns: Object.values(table.columns).map((column) =>
			toDrizzleColumn(
				table,
				column,
				referencesByColumn.get(column.name) ?? null,
			),
		),
		indexes,
		uniqueConstraints,
		checks: table.checks.map((check) => ({
			name: check.name,
			expression: renderExpression(dialect, check.expression),
		})),
		source: fromPlugin ? "plugin" : "base",
		pluginName: fromPlugin ? owner.name : null,
	};
};

/**
 * Lower a Portable Schema (DSL input or canonical Schema IR) to the Drizzle
 * compile target. Check constraints and partial-index predicates are rendered
 * to SQL against the given dialect, so the result is dialect-specific.
 */
export const toDrizzleIR = (
	schema: SchemaInput,
	options: ToDrizzleIROptions,
): SchemaIR => {
	const canonical = toSchemaIR(schema);
	const tables: Record<string, TableIR> = {};
	const pluginNames = new Set<string>();

	for (const table of canonical.tables) {
		const lowered = toDrizzleTable(options.dialect, table);
		tables[table.name] = lowered;
		if (lowered.pluginName) pluginNames.add(lowered.pluginName);
	}

	return {
		irVersion: IR_VERSION,
		tables,
		plugins: [...pluginNames].map((name) => ({ name, dependsOn: [] })),
	};
};
