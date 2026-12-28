import type {
	AnyColumnRef,
	CheckIR,
	ColumnDataType,
	ColumnIR,
	ColumnValue,
	DeferredTableExtraIR,
	ExpressionIR,
	ExpressionValue,
	ForeignKeyIR,
	IndexIR,
	JsonValue,
	MutationGuardIR,
	MutationGuardPredicate,
	RuntimeSchemaReference,
	SchemaReference,
	SchemaReferenceResolver,
	SchemaReferenceResult,
	TableRef,
	UniqueIR,
} from "../engine/ir.js";
import { immutableSnapshot } from "../internal/snapshot.js";
import {
	and,
	asExpression,
	gt,
	gte,
	isNotNull,
	isNull,
	lt,
	ne,
	or,
} from "./expressions.js";

type NonEmptyColumnRefs = readonly [AnyColumnRef, ...AnyColumnRef[]];

type ColumnOfRef<TRef> =
	TRef extends AnyColumnRef<infer TColumn, unknown> ? TColumn : never;
type SchemaOfRef<TRef> =
	TRef extends AnyColumnRef<ColumnIR, infer TSchemaContext>
		? TSchemaContext
		: SchemaReference;
type SchemaOfColumns<TColumns extends readonly AnyColumnRef[]> = SchemaOfRef<
	TColumns[number]
>;
type DefinedSchemaContext<TSchemaContext> = {
	[K in keyof TSchemaContext]-?: NonNullable<TSchemaContext[K]>;
};

type IsBroadColumn<TColumn> = TColumn extends ColumnIR
	? ColumnIR extends TColumn
		? true
		: ColumnDataType extends TColumn["type"]
			? true
			: false
	: true;

type IsCompatibleColumn<TLocal, TReferenced> = TLocal extends ColumnIR
	? TReferenced extends ColumnIR
		? IsBroadColumn<TLocal> extends true
			? true
			: IsBroadColumn<TReferenced> extends true
				? true
				: TLocal["type"] extends TReferenced["type"]
					? true
					: TLocal["type"] extends "id"
						? TReferenced["type"] extends "integer" | "bigint"
							? true
							: false
						: TReferenced["type"] extends "id"
							? TLocal["type"] extends "integer" | "bigint"
								? true
								: false
							: false
		: false
	: false;

type CompatibleRef<TLocal, TReferenced> = TLocal extends AnyColumnRef
	? TReferenced extends AnyColumnRef
		? IsCompatibleColumn<
				ColumnOfRef<TLocal>,
				ColumnOfRef<TReferenced>
			> extends true
			? TReferenced
			: never
		: never
	: never;

type CompatibleRefTuple<
	TLocal extends readonly AnyColumnRef[],
	TReferenced extends readonly AnyColumnRef[],
> = TLocal["length"] extends TReferenced["length"]
	? TReferenced["length"] extends TLocal["length"]
		? {
				[K in keyof TReferenced]: K extends keyof TLocal
					? CompatibleRef<TLocal[K], TReferenced[K]>
					: never;
			}
		: never
	: never;

type CompatibleReferenceResult<
	TLocal extends readonly AnyColumnRef[],
	TReferenced,
> = TReferenced extends AnyColumnRef
	? CompatibleRefTuple<TLocal, readonly [TReferenced]>[0]
	: TReferenced extends readonly AnyColumnRef[]
		? CompatibleRefTuple<TLocal, TReferenced>
		: never;

type AllLocalColumnsNullable<TColumns extends readonly AnyColumnRef[]> =
	TColumns[number] extends AnyColumnRef<infer TColumn, unknown>
		? false extends TColumn["nullable"]
			? false
			: true
		: false;

// `set_null` needs every local column nullable; `set_default` is omitted because MySQL InnoDB rejects it.
type NullableActionFor<TColumns extends readonly AnyColumnRef[]> =
	| "cascade"
	| "restrict"
	| "no_action"
	| (AllLocalColumnsNullable<TColumns> extends true ? "set_null" : never);

type ForeignKeyBuilder<TColumns extends readonly AnyColumnRef[]> = Omit<
	ForeignKeyIR,
	"onDelete" | "onUpdate"
> & {
	$ir(): ForeignKeyIR;
	onDelete(action: NullableActionFor<TColumns>): ForeignKeyBuilder<TColumns>;
	onUpdate(action: NullableActionFor<TColumns>): ForeignKeyBuilder<TColumns>;
};

type WhereCapable<TExtra extends IndexIR | UniqueIR> = Omit<
	TExtra,
	"where" | "metadata"
> & {
	$ir(): TExtra;
	where(expression: ExpressionIR): WhereCapable<TExtra>;
	when(expression: ExpressionIR): WhereCapable<TExtra>;
	metadata(metadata: Record<string, JsonValue>): WhereCapable<TExtra>;
};

const withWhere = <TExtra extends IndexIR | UniqueIR>(
	state: TExtra,
): WhereCapable<TExtra> =>
	// SAFETY: Spreading `state` preserves all `Omit<TExtra, "where" | "metadata">` fields while replacing `where`/`metadata` with builder methods.
	({
		...state,
		$ir: () => immutableSnapshot(state),
		where: (expression: ExpressionIR) =>
			withWhere({ ...state, where: expression }),
		when: (expression: ExpressionIR) =>
			withWhere({ ...state, where: expression }),
		metadata: (metadata: Record<string, JsonValue>) =>
			withWhere({ ...state, metadata: { ...state.metadata, ...metadata } }),
	}) as WhereCapable<TExtra>;

export const index = (name: string) => ({
	on: (...columns: NonEmptyColumnRefs): WhereCapable<IndexIR> =>
		withWhere({ kind: "index", name, columns: [...columns] }),
});

export const unique = (name: string) => ({
	on: (...columns: NonEmptyColumnRefs): WhereCapable<UniqueIR> =>
		withWhere({
			kind: "unique",
			name,
			columns: [...columns],
		}),
});

const makeCheck = (
	name: string,
	expression: ExpressionIR,
	metadata?: Record<string, JsonValue>,
): CheckIR => ({
	kind: "check",
	name,
	expression,
	metadata,
});

type CheckFactory = (
	table: TableRef<Record<string, ColumnIR>, unknown>,
) => ExpressionIR;

export function check(name: string): {
	expr(expression: ExpressionIR): CheckIR;
};
export function check(name: string, expression: ExpressionIR): CheckIR;
export function check(
	name: string,
	factory: CheckFactory,
): DeferredTableExtraIR;
export function check(
	name: string,
	expressionOrFactory?: ExpressionIR | CheckFactory,
):
	| CheckIR
	| DeferredTableExtraIR
	| { expr(expression: ExpressionIR): CheckIR } {
	if (!expressionOrFactory) {
		return {
			expr: (expression: ExpressionIR): CheckIR => makeCheck(name, expression),
		};
	}
	if (expressionOrFactory instanceof Function) {
		return {
			$irForTable: (table: TableRef<Record<string, ColumnIR>, unknown>) =>
				makeCheck(name, expressionOrFactory(table)),
		};
	}
	return makeCheck(name, expressionOrFactory);
}

/** `column > 0`; NULL passes, since a CHECK accepts NULL on both targets. */
export const positive = (name: string, column: AnyColumnRef): CheckIR =>
	makeCheck(name, gt(asExpression(column), 0), { invariant: "positive" });

/** `column >= 0`; NULL passes, as with {@link positive}. */
export const nonNegative = (name: string, column: AnyColumnRef): CheckIR =>
	makeCheck(name, gte(asExpression(column), 0), { invariant: "non_negative" });

export const positiveWhenPresent = (
	name: string,
	column: AnyColumnRef,
): CheckIR =>
	makeCheck(name, or(isNull(column), gt(asExpression(column), 0)), {
		invariant: "positive_when_present",
	});

export const nonNegativeWhenPresent = (
	name: string,
	column: AnyColumnRef,
): CheckIR =>
	makeCheck(name, or(isNull(column), gte(asExpression(column), 0)), {
		invariant: "non_negative_when_present",
	});

/** `start < end`; a NULL on either side passes unless `nullable: false`. */
export const dateRange = (
	name: string,
	input: { start: AnyColumnRef; end: AnyColumnRef; nullable?: boolean },
): CheckIR =>
	makeCheck(
		name,
		input.nullable === false
			? lt(asExpression(input.start), input.end)
			: or(
					isNull(input.start),
					isNull(input.end),
					lt(asExpression(input.start), input.end),
				),
		{ invariant: "date_range" },
	);

export const requiredWhen = (
	name: string,
	input: {
		when: ExpressionIR;
		require: AnyColumnRef | readonly AnyColumnRef[];
	},
): CheckIR => {
	const requiredColumns: readonly AnyColumnRef[] = Array.isArray(input.require)
		? input.require
		: [input.require];
	const required = requiredColumns.map((column) => isNotNull(column));
	return makeCheck(
		name,
		or(ne(asExpression(input.when), true), and(...required)),
		{
			invariant: "required_when",
		},
	);
};

export const requiredIf = requiredWhen;

export const exclusiveFields = (
	name: string,
	input: {
		when?: ExpressionIR | undefined;
		require?: readonly AnyColumnRef[] | undefined;
		forbid?: readonly AnyColumnRef[] | undefined;
	},
): CheckIR => {
	const required = (input.require ?? []).map((column) => isNotNull(column));
	const forbidden = (input.forbid ?? []).map((column) => isNull(column));
	const body = and(...required, ...forbidden);
	return makeCheck(
		name,
		input.when ? or(ne(asExpression(input.when), true), body) : body,
		{
			invariant: "exclusive_fields",
		},
	);
};

export const atLeastOne = (
	name: string,
	columns: readonly AnyColumnRef[],
): CheckIR =>
	makeCheck(name, or(...columns.map((column) => isNotNull(column))), {
		invariant: "at_least_one",
	});

/** Rejects UPDATE, DELETE and TRUNCATE with triggers; MySQL row-based replication and privileged DDL bypass it. */
export const immutable = (options?: {
	allowInsert?: boolean;
}): MutationGuardIR => ({
	kind: "mutation_guard",
	name: "immutable",
	operations:
		options?.allowInsert === false
			? ["insert", "update", "delete"]
			: ["update", "delete"],
	predicate: { kind: "all_rows" },
	metadata: { guard: "immutable" },
});

/** Rejects DELETE but allows UPDATE, with the same limits as {@link immutable}. */
export const undeletable = (): MutationGuardIR => ({
	kind: "mutation_guard",
	name: "undeletable",
	operations: ["delete"],
	predicate: { kind: "all_rows" },
	metadata: { guard: "undeletable" },
});

type FreezeColumnRef<TColumn extends ColumnIR> = TColumn extends {
	array: Exclude<ColumnIR["array"], undefined>;
}
	? never
	: TColumn["type"] extends "json" | "timestamp" | "timestamptz"
		? never
		: AnyColumnRef<TColumn>;

/** Rejects UPDATE/DELETE once the old row's `column` is in `values`, except updates that change only `writable` columns; a NULL value stays writable and TRUNCATE is always refused. */
export const freezeWhen = <TColumn extends ColumnIR>(
	column: FreezeColumnRef<TColumn>,
	values: readonly [ColumnValue<TColumn>, ...ColumnValue<TColumn>[]],
	options: { writable?: readonly AnyColumnRef[] } = {},
): MutationGuardIR => {
	// SAFETY: `FreezeColumnRef<TColumn>` excludes array, json, timestamp, and timestamptz columns, so `ColumnValue<TColumn>` is an `ExpressionValue`.
	const frozenValues = [...values] as ExpressionValue[];
	const predicate: Extract<MutationGuardPredicate, { kind: "old_column_in" }> =
		{
			kind: "old_column_in",
			column: column.name,
			values: frozenValues,
		};
	if (options.writable?.length) {
		predicate.writable = options.writable.map((entry) => entry.name);
	}
	return {
		kind: "mutation_guard",
		name: "freeze_when",
		operations: ["update", "delete"],
		predicate,
		metadata: { guard: "freeze_when" },
	};
};

const withActions = <TColumns extends readonly AnyColumnRef[]>(
	state: ForeignKeyIR,
): ForeignKeyBuilder<TColumns> => ({
	...state,
	$ir: () => immutableSnapshot(state),
	onDelete(action: NullableActionFor<TColumns>) {
		return withActions<TColumns>({ ...state, onDelete: action });
	},
	onUpdate(action: NullableActionFor<TColumns>) {
		return withActions<TColumns>({ ...state, onUpdate: action });
	},
});

const eraseReferenceResolver = <
	TSchemaContext,
	TReferenced extends Exclude<SchemaReferenceResult, undefined>,
>(
	resolver: (schema: DefinedSchemaContext<TSchemaContext>) => TReferenced,
): SchemaReferenceResolver => {
	return (schema: RuntimeSchemaReference) =>
		// SAFETY: Resolvers are stored erased so the registry can invoke them after every plugin has contributed its table references.
		resolver(schema as DefinedSchemaContext<TSchemaContext>);
};

export const foreignKey = (name: string) => ({
	columns: <const TColumns extends NonEmptyColumnRefs>(
		...columns: TColumns
	) => ({
		references: <
			const TSchemaContext extends SchemaOfColumns<TColumns>,
			const TReferenced extends Exclude<SchemaReferenceResult, undefined> =
				Exclude<SchemaReferenceResult, undefined>,
		>(
			resolver: (
				schema: DefinedSchemaContext<TSchemaContext>,
			) => TReferenced & CompatibleReferenceResult<TColumns, TReferenced>,
		) =>
			withActions<TColumns>({
				kind: "foreign_key",
				name,
				columns: [...columns],
				references: { table: "", columns: [] },
				referenceResolver: eraseReferenceResolver(resolver),
			}),
	}),
});
