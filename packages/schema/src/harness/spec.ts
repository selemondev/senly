// A plain-JSON spec lets the shrinker edit fields, the corpus replay JSON, and fault injection stop mid-build.
// JSON can't hold `bigint`, so it is stored as `{ bigint: "10" }` and revived on materialization.
import { column } from "@/builder/column";
import {
	atLeastOne,
	check,
	dateRange,
	exclusiveFields,
	foreignKey,
	freezeWhen,
	immutable,
	index,
	nonNegative,
	positive,
	requiredWhen,
	undeletable,
	unique,
} from "@/builder/constraints";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import type {
	ColumnBuilder,
	ColumnDataType,
	ColumnIR,
	ColumnRef,
	ExpressionIR,
	LooseSchemaContext,
	ReferentialAction,
	SchemaIR,
	TableBuilder,
	TableExtraInput,
	TableRef,
} from "@/engine/ir";

export type JsonBigint = { bigint: string };

export type DefaultSpec =
	| { kind: "literal"; value: string | number | boolean | null | JsonBigint }
	| { kind: "json"; value: unknown }
	| { kind: "now" };

export interface ColumnSpec {
	/** Key in the `defineTable` columns record. */
	property: string;
	name: string;
	type: ColumnDataType;
	length?: number;
	precision?: number;
	scale?: number;
	enumValues?: string[];
	enumName?: string;
	array?: boolean;
	notNull?: boolean;
	primaryKey?: boolean;
	unique?: boolean;
	indexed?: boolean;
	autoIncrement?: boolean;
	default?: DefaultSpec;
	defaultUuidV7?: boolean;
	onUpdateNow?: boolean;
}

/** A predicate over the table's own columns, by property name. */
export type PredicateSpec =
	| { kind: "isNotNull"; column: string }
	| { kind: "isNull"; column: string }
	| { kind: "eq"; column: string; value: string | number | boolean | null }
	| { kind: "gt"; column: string; value: number }
	| { kind: "like"; column: string; pattern: string }
	| { kind: "matches"; column: string; pattern: string }
	| { kind: "and"; terms: PredicateSpec[] }
	| { kind: "or"; terms: PredicateSpec[] };

export type CheckSpec =
	| { name: string; kind: "positive"; column: string }
	| { name: string; kind: "nonNegative"; column: string }
	| { name: string; kind: "dateRange"; start: string; end: string }
	| { name: string; kind: "atLeastOne"; columns: string[] }
	| { name: string; kind: "requiredWhen"; when: string; require: string[] }
	| {
			name: string;
			kind: "exclusiveFields";
			require: string[];
			forbid: string[];
	  }
	| { name: string; kind: "predicate"; predicate: PredicateSpec };

export interface IndexSpec {
	name: string;
	/** Column property names. */
	columns: string[];
	where?: PredicateSpec;
}

export interface UniqueSpec {
	name: string;
	columns: string[];
	where?: PredicateSpec;
}

export interface ForeignKeySpec {
	name: string;
	/** Local column property names. */
	columns: string[];
	/** Target table KEY (the `tables` record key), not its physical name. */
	targetTable: string;
	/** Target column property names. */
	targetColumns: string[];
	onDelete?: ReferentialAction;
	onUpdate?: Exclude<ReferentialAction, "set_null">;
}

export type GuardSpec =
	| { kind: "immutable" }
	| { kind: "undeletable" }
	| {
			kind: "freezeWhen";
			column: string;
			values: (string | number | boolean)[];
	  };

export interface TableSpec {
	/** Key in the `buildSchema` tables record; also the FK resolution key. */
	key: string;
	name: string;
	columns: ColumnSpec[];
	checks: CheckSpec[];
	indexes: IndexSpec[];
	uniques: UniqueSpec[];
	foreignKeys: ForeignKeySpec[];
	guard?: GuardSpec;
}

export interface SchemaSpec {
	tables: TableSpec[];
}

const isJsonBigint = (
	value: string | number | boolean | null | JsonBigint,
): value is JsonBigint =>
	value instanceof Object &&
	"bigint" in value &&
	Object.prototype.toString.call(value.bigint) === "[object String]";

const reviveDefault = (
	value: DefaultSpec & { kind: "literal" },
): string | number | boolean | bigint | null =>
	isJsonBigint(value.value) ? BigInt(value.value.bigint) : value.value;

type AnyColumnBuilder = ColumnBuilder<ColumnIR> & {
	notNull(): AnyColumnBuilder;
	primaryKey(): AnyColumnBuilder;
	array?: () => AnyColumnBuilder;
	unique?: () => AnyColumnBuilder;
	index?: () => AnyColumnBuilder;
	autoIncrement?: () => AnyColumnBuilder;
	// STRUCTURAL: the real `default` narrows per column type, which this erased builder view can't express.
	default?: (value: unknown) => AnyColumnBuilder;
	defaultNow?: () => AnyColumnBuilder;
	runtimeDefaultUuidV7?: () => AnyColumnBuilder;
	runtimeOnUpdateNow?: () => AnyColumnBuilder;
};

interface EnumColumnOptions {
	enumName?: string;
	length?: number;
}

const baseColumn = (spec: ColumnSpec): ColumnBuilder<ColumnIR> => {
	const name = spec.name;
	switch (spec.type) {
		case "id":
			return column.id(name);
		case "uuid":
			return column.uuid(name);
		case "string":
			return column.string(name, {
				length: spec.length ?? 191,
			});
		case "text":
			return column.text(name);
		case "integer":
			return column.integer(name);
		case "bigint":
			return column.bigint(name);
		case "boolean":
			return column.boolean(name);
		case "timestamp":
			return column.timestamp(name);
		case "timestamptz":
			return column.timestamptz(name);
		case "date":
			return column.date(name);
		case "json":
			return column.json(name);
		case "decimal":
			return column.decimal(name, {
				precision: spec.precision ?? 20,
				scale: spec.scale ?? 4,
			});
		case "enum": {
			const options: EnumColumnOptions = {};
			if (spec.enumName !== undefined) options.enumName = spec.enumName;
			if (spec.length !== undefined) options.length = spec.length;
			// SAFETY: `column.enum` passes the array through verbatim so malformed-spec tests can exercise empty enumValues.
			const values = (spec.enumValues ?? ["A"]) as [string, ...string[]];
			return column.enum(name, values, options);
		}
		default: {
			const unhandled: never = spec.type;
			throw new Error(`unhandled column type ${String(unhandled)}`);
		}
	}
};

export const materializeColumn = (spec: ColumnSpec): AnyColumnBuilder => {
	// SAFETY: Every concrete column builder extends ColumnBuilder<ColumnIR> and only attaches the optional modifier methods guarded below.
	let builder = baseColumn(spec) as AnyColumnBuilder;
	if (spec.array && builder.array) builder = builder.array();
	if (spec.notNull) builder = builder.notNull();
	if (spec.primaryKey) builder = builder.primaryKey();
	if (spec.autoIncrement && builder.autoIncrement) {
		builder = builder.autoIncrement();
	}
	if (spec.unique && builder.unique) builder = builder.unique();
	if (spec.indexed && builder.index) builder = builder.index();
	if (spec.default) {
		if (spec.default.kind === "now" && builder.defaultNow) {
			builder = builder.defaultNow();
		} else if (spec.default.kind === "json" && builder.default) {
			builder = builder.default(spec.default.value);
		} else if (spec.default.kind === "literal" && builder.default) {
			builder = builder.default(reviveDefault(spec.default));
		}
	}
	if (spec.defaultUuidV7 && builder.runtimeDefaultUuidV7) {
		builder = builder.runtimeDefaultUuidV7();
	}
	if (spec.onUpdateNow && builder.runtimeOnUpdateNow) {
		builder = builder.runtimeOnUpdateNow();
	}
	return builder;
};

type Refs = TableRef<Record<string, ColumnIR>, LooseSchemaContext>;
type SpecColumnRef = ColumnRef<ColumnIR, LooseSchemaContext>;

const ref = (table: Refs, property: string): SpecColumnRef => {
	const found = table[property];
	if (!found) {
		throw new Error(`spec references unknown column property "${property}"`);
	}
	return found;
};

const toNonEmptyRefs = (
	table: Refs,
	properties: readonly string[],
): [SpecColumnRef, ...SpecColumnRef[]] => {
	const refs = properties.map((property) => ref(table, property));
	// SAFETY: Valid specs always provide non-empty column lists; passing empty arrays through lets malformed-spec tests reach the compiler.
	return refs as [SpecColumnRef, ...SpecColumnRef[]];
};

const predicate = (table: Refs, spec: PredicateSpec): ExpressionIR => {
	switch (spec.kind) {
		case "isNotNull":
			return ref(table, spec.column).isNotNull();
		case "isNull":
			return ref(table, spec.column).isNull();
		case "eq":
			return ref(table, spec.column).eq(spec.value);
		case "gt":
			return ref(table, spec.column).gt(spec.value);
		case "like":
			return ref(table, spec.column).like(spec.pattern);
		case "matches":
			return ref(table, spec.column).matches(spec.pattern);
		case "and":
			return {
				kind: "logical",
				operator: "and",
				expressions: spec.terms.map((term) => predicate(table, term)),
			};
		case "or":
			return {
				kind: "logical",
				operator: "or",
				expressions: spec.terms.map((term) => predicate(table, term)),
			};
		default: {
			const unhandled: never = spec;
			throw new Error(`unhandled predicate ${JSON.stringify(unhandled)}`);
		}
	}
};

const materializeCheck = (table: Refs, spec: CheckSpec): TableExtraInput => {
	switch (spec.kind) {
		case "positive":
			return positive(spec.name, ref(table, spec.column));
		case "nonNegative":
			return nonNegative(spec.name, ref(table, spec.column));
		case "dateRange":
			return dateRange(spec.name, {
				start: ref(table, spec.start),
				end: ref(table, spec.end),
			});
		case "atLeastOne":
			return atLeastOne(
				spec.name,
				spec.columns.map((property) => ref(table, property)),
			);
		case "requiredWhen":
			return requiredWhen(spec.name, {
				when: ref(table, spec.when).eq(true),
				require: spec.require.map((property) => ref(table, property)),
			});
		case "exclusiveFields":
			return exclusiveFields(spec.name, {
				require: spec.require.map((property) => ref(table, property)),
				forbid: spec.forbid.map((property) => ref(table, property)),
			});
		case "predicate":
			return check(spec.name, predicate(table, spec.predicate));
		default: {
			const unhandled: never = spec;
			throw new Error(`unhandled check ${JSON.stringify(unhandled)}`);
		}
	}
};

/** Builds one table with the real `defineTable`, resolving foreign keys as an author would. */
export const materializeTable = (spec: TableSpec): TableBuilder => {
	const columns: Record<string, ColumnBuilder> = {};
	for (const columnSpec of spec.columns) {
		columns[columnSpec.property] = materializeColumn(columnSpec);
	}

	const extras = (table: Refs): TableExtraInput[] => {
		const out: TableExtraInput[] = [];
		for (const checkSpec of spec.checks) {
			out.push(materializeCheck(table, checkSpec));
		}
		for (const indexSpec of spec.indexes) {
			const built = index(indexSpec.name).on(
				...toNonEmptyRefs(table, indexSpec.columns),
			);
			out.push(
				indexSpec.where
					? built.where(predicate(table, indexSpec.where))
					: built,
			);
		}
		for (const uniqueSpec of spec.uniques) {
			const built = unique(uniqueSpec.name).on(
				...toNonEmptyRefs(table, uniqueSpec.columns),
			);
			out.push(
				uniqueSpec.where
					? built.where(predicate(table, uniqueSpec.where))
					: built,
			);
		}
		for (const fk of spec.foreignKeys) {
			let built = foreignKey(fk.name)
				.columns(...toNonEmptyRefs(table, fk.columns))
				.references((schema) => {
					const target = schema[fk.targetTable];
					const resolved = target
						? fk.targetColumns.map((property) => {
								const found = target[property];
								if (!found) throw new Error("unresolved target column");
								return found;
							})
						: undefined;
					const result =
						resolved && resolved.length === 1 ? resolved[0] : resolved;
					// SAFETY: `references` expects a tuple matching local arity; returning the runtime union lets missing targets and mismatched arities reach the compiler.
					return result as SpecColumnRef[];
				});
			if (fk.onDelete) {
				// SAFETY: Erased `ColumnIR` has `nullable: boolean`, hiding `set_null` from the builder type; passing it through lets the compiler validate nullability.
				built = built.onDelete(
					fk.onDelete as Exclude<ReferentialAction, "set_null">,
				);
			}
			if (fk.onUpdate) built = built.onUpdate(fk.onUpdate);
			out.push(built);
		}
		if (spec.guard) {
			if (spec.guard.kind === "immutable") out.push(immutable());
			else if (spec.guard.kind === "undeletable") out.push(undeletable());
			else {
				out.push(
					freezeWhen(
						ref(table, spec.guard.column),
						// SAFETY: `ColumnValue<ColumnIR>` collapses to `never` on an erased column ref, and malformed specs also pass empty value arrays to the compiler.
						spec.guard.values as never,
					),
				);
			}
		}
		return out;
	};

	return defineTable(spec.name, columns, extras);
};

/** Called before each builder step; the fault injector uses it to abort at a chosen step. */
export type StepHook = (label: string) => void;

/** Drive the real builder + compiler. Throws exactly what the library throws. */
export const materialize = (spec: SchemaSpec, onStep?: StepHook): SchemaIR => {
	const tables: Record<string, TableBuilder> = {};
	for (const tableSpec of spec.tables) {
		onStep?.(`table:${tableSpec.key}`);
		tables[tableSpec.key] = materializeTable(tableSpec);
	}
	onStep?.("buildSchema");
	return buildSchema({ tables });
};

export const tryMaterialize = (
	spec: SchemaSpec,
): { ok: true; schema: SchemaIR } | { ok: false; error: unknown } => {
	try {
		return { ok: true, schema: materialize(spec) };
	} catch (error) {
		return { ok: false, error };
	}
};

export const cloneSpec = (spec: SchemaSpec): SchemaSpec =>
	structuredClone(spec);
