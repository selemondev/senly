/**
 * `SchemaSpec` — a plain-JSON description of a schema definition.
 *
 * The random generator produces one of these; {@link materialize} drives the
 * **real builder API** from it. Keeping the description separate from the
 * builder calls is what makes the rest of the harness possible:
 *
 *  - the shrinker deletes and simplifies fields of a spec, not of a closure;
 *  - the regression corpus stores specs as JSON, so a failing input from a year
 *    ago replays byte-for-byte against today's builder;
 *  - a fault injector can stop `materialize` after N builder calls.
 *
 * The only IR value that JSON cannot hold is `bigint`. The harness stores it as
 * `{ bigint: "10" }` and revives it during materialization.
 */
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
	/** Physical column name. */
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

const isJsonBigint = (value: unknown): value is JsonBigint =>
	typeof value === "object" &&
	value !== null &&
	"bigint" in value &&
	typeof (value as JsonBigint).bigint === "string";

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
	// STRUCTURAL: the real `default` narrows per column type
	// (`DefaultValueForColumn<T>`), so once this view erases that type parameter
	// to hold any column's builder, no single parameter type is correct.
	default?: (value: unknown) => AnyColumnBuilder;
	defaultNow?: () => AnyColumnBuilder;
	runtimeDefaultUuidV7?: () => AnyColumnBuilder;
	runtimeOnUpdateNow?: () => AnyColumnBuilder;
};

const baseColumn = (spec: ColumnSpec): AnyColumnBuilder => {
	const name = spec.name;
	switch (spec.type) {
		case "id":
			return column.id(name) as unknown as AnyColumnBuilder;
		case "uuid":
			return column.uuid(name) as unknown as AnyColumnBuilder;
		case "string":
			return column.string(name, {
				length: spec.length ?? 191,
			}) as unknown as AnyColumnBuilder;
		case "text":
			return column.text(name) as unknown as AnyColumnBuilder;
		case "integer":
			return column.integer(name) as unknown as AnyColumnBuilder;
		case "bigint":
			return column.bigint(name) as unknown as AnyColumnBuilder;
		case "boolean":
			return column.boolean(name) as unknown as AnyColumnBuilder;
		case "timestamp":
			return column.timestamp(name) as unknown as AnyColumnBuilder;
		case "timestamptz":
			return column.timestamptz(name) as unknown as AnyColumnBuilder;
		case "date":
			return column.date(name) as unknown as AnyColumnBuilder;
		case "json":
			return column.json(name) as unknown as AnyColumnBuilder;
		case "decimal":
			return column.decimal(name, {
				precision: spec.precision ?? 20,
				scale: spec.scale ?? 4,
			}) as unknown as AnyColumnBuilder;
		case "enum":
			return column.enum(
				name,
				(spec.enumValues ?? ["A"]) as [string, ...string[]],
				{
					...(spec.enumName === undefined ? {} : { enumName: spec.enumName }),
					...(spec.length === undefined ? {} : { length: spec.length }),
				},
			) as unknown as AnyColumnBuilder;
		default: {
			const unhandled: never = spec.type;
			throw new Error(`unhandled column type ${String(unhandled)}`);
		}
	}
};

export const materializeColumn = (spec: ColumnSpec): AnyColumnBuilder => {
	let builder = baseColumn(spec);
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

type Refs = TableRef<Record<string, ColumnIR>, unknown>;

const ref = (table: Refs, property: string): ColumnRef => {
	const found = table[property];
	if (!found) {
		throw new Error(`spec references unknown column property "${property}"`);
	}
	return found as ColumnRef;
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

/**
 * Build one table with the real `defineTable`, resolving foreign keys against
 * the compiled schema graph exactly as an author would.
 */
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
			// The generator never emits an empty key (validated in the spec layer),
			// so the cast to the builder's non-empty tuple is structural, like the
			// foreignKey resolver erasure below.
			const built = index(indexSpec.name).on(
				...(indexSpec.columns.map((property) => ref(table, property)) as [
					ColumnRef,
					...ColumnRef[],
				]),
			);
			out.push(
				(indexSpec.where
					? built.where(predicate(table, indexSpec.where))
					: built) as unknown as TableExtraInput,
			);
		}
		for (const uniqueSpec of spec.uniques) {
			const built = unique(uniqueSpec.name).on(
				...(uniqueSpec.columns.map((property) => ref(table, property)) as [
					ColumnRef,
					...ColumnRef[],
				]),
			);
			out.push(
				(uniqueSpec.where
					? built.where(predicate(table, uniqueSpec.where))
					: built) as unknown as TableExtraInput,
			);
		}
		for (const fk of spec.foreignKeys) {
			let built = foreignKey(fk.name)
				.columns(
					...(fk.columns.map((property) => ref(table, property)) as [
						ColumnRef,
						...ColumnRef[],
					]),
				)
				.references(((schema: Record<string, Refs | undefined>) => {
					const target = schema[fk.targetTable];
					if (!target) return undefined;
					const resolved = fk.targetColumns.map((property) => {
						const found = target[property];
						if (!found) throw new Error("unresolved target column");
						return found as ColumnRef;
					});
					return resolved.length === 1 ? resolved[0] : resolved;
					// The builder's `references` signature narrows the schema context to
					// the caller's declared table set; a generic driver has no such type,
					// so the resolver is erased to the runtime shape the compiler
					// actually calls it with (`compiler.ts:519`).
				}) as unknown as Parameters<
					ReturnType<ReturnType<typeof foreignKey>["columns"]>["references"]
				>[0]);
			if (fk.onDelete) built = built.onDelete(fk.onDelete as never);
			if (fk.onUpdate) built = built.onUpdate(fk.onUpdate);
			out.push(built as unknown as TableExtraInput);
		}
		if (spec.guard) {
			if (spec.guard.kind === "immutable") out.push(immutable());
			else if (spec.guard.kind === "undeletable") out.push(undeletable());
			else {
				out.push(
					freezeWhen(
						ref(table, spec.guard.column) as ColumnRef<ColumnIR>,
						spec.guard.values as never,
					),
				);
			}
		}
		return out;
	};

	return defineTable(spec.name, columns, extras as never) as TableBuilder;
};

/**
 * Called before each builder step, in order.
 *
 * The fault injector uses this to abort compilation at a chosen step and walk
 * the failure point forward; nothing else passes it.
 */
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

/** Compile, returning the error instead of throwing. */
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
	JSON.parse(JSON.stringify(spec)) as SchemaSpec;
