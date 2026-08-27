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
	MutationGuardIR,
	RuntimeSchemaReference,
	SchemaReference,
	SchemaReferenceResolver,
	SchemaReferenceResult,
	TableRef,
	UniqueIR,
} from "@/engine/ir";
import { immutableSnapshot } from "@/internal/snapshot";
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
} from "./expressions";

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

/**
 * The actions valid for `on delete` / `on update`.
 *
 * `set_null` is offered only when every local column is nullable (setting a NOT
 * NULL column to NULL is rejected by both targets). It is valid for BOTH events:
 * PostgreSQL supports `ON UPDATE SET NULL`, and so does MySQL InnoDB — "Both
 * `ON DELETE SET NULL` and `ON UPDATE SET NULL` clauses are supported"
 * (https://dev.mysql.com/doc/refman/8.4/en/create-table-foreign-keys.html).
 *
 * `set_default` is deliberately ABSENT from `ReferentialAction` itself: MySQL
 * InnoDB "reject[s] table definitions containing ON DELETE SET DEFAULT or ON
 * UPDATE SET DEFAULT clauses" (same page), so it cannot be enforced portably.
 */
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
	metadata(metadata: Record<string, unknown>): WhereCapable<TExtra>;
};

const withWhere = <TExtra extends IndexIR | UniqueIR>(
	state: TExtra,
): WhereCapable<TExtra> =>
	({
		...state,
		$ir: () => immutableSnapshot(state),
		where: (expression: ExpressionIR) =>
			withWhere({ ...state, where: expression }),
		when: (expression: ExpressionIR) =>
			withWhere({ ...state, where: expression }),
		metadata: (metadata: Record<string, unknown>) =>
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
	metadata?: Record<string, unknown>,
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
	if (typeof expressionOrFactory === "function") {
		return {
			$irForTable: (table: TableRef<Record<string, ColumnIR>, unknown>) =>
				makeCheck(name, expressionOrFactory(table)),
		};
	}
	return makeCheck(name, expressionOrFactory);
}

/**
 * `column > 0`. **NULL behaviour**: a NULL column passes (the predicate
 * evaluates to NULL, which a CHECK constraint accepts on both targets). If the
 * column is nullable and NULL should not satisfy the rule, either make the
 * column `notNull()` or say what you mean with {@link positiveWhenPresent}.
 */
export const positive = (name: string, column: AnyColumnRef): CheckIR =>
	makeCheck(name, gt(asExpression(column), 0), { invariant: "positive" });

/**
 * `column >= 0`. **NULL behaviour**: a NULL column passes — same reasoning as
 * {@link positive}. See {@link nonNegativeWhenPresent} for the explicit form.
 */
export const nonNegative = (name: string, column: AnyColumnRef): CheckIR =>
	makeCheck(name, gte(asExpression(column), 0), { invariant: "non_negative" });

/** `column IS NULL OR column > 0` — NULL is explicitly allowed. */
export const positiveWhenPresent = (
	name: string,
	column: AnyColumnRef,
): CheckIR =>
	makeCheck(name, or(isNull(column), gt(asExpression(column), 0)), {
		invariant: "positive_when_present",
	});

/** `column IS NULL OR column >= 0` — NULL is explicitly allowed. */
export const nonNegativeWhenPresent = (
	name: string,
	column: AnyColumnRef,
): CheckIR =>
	makeCheck(name, or(isNull(column), gte(asExpression(column), 0)), {
		invariant: "non_negative_when_present",
	});

/**
 * `start < end`. **NULL behaviour**: by default either side may be NULL (the
 * predicate passes); pass `nullable: false` to require both present.
 */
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

/** At least one of `columns` must be non-NULL. No NULL caveat: a NULL simply does not satisfy it. */
export const atLeastOne = (
	name: string,
	columns: readonly AnyColumnRef[],
): CheckIR =>
	makeCheck(name, or(...columns.map((column) => isNotNull(column))), {
		invariant: "at_least_one",
	});

/**
 * Mark a table as an **immutable record table**: reject `UPDATE` and `DELETE`.
 * Rows may only be inserted. Return it from the `defineTable` extras callback;
 * it is stored as the table's single {@link MutationGuardIR} and consumed by
 * the trigger emitter.
 *
 * ## Enforced scope — read this before relying on it
 *
 * Row-level `BEFORE` triggers reject `UPDATE` and `DELETE`. PostgreSQL also
 * emits a statement-level TRUNCATE trigger. MySQL emits an empty sentinel
 * table with an inbound foreign key, because MySQL has no statement trigger
 * and does not fire row triggers for TRUNCATE. Both targets therefore reject
 * TRUNCATE on guarded tables.
 *
 * - **MySQL cascaded FK actions** — MySQL does not activate row triggers for
 *   native cascades, so guarded actions are lowered through parent-trigger DML.
 *   The ordinary child write then activates the mutation guard.
 * - **MySQL row-based replication** — the replica applies row events without
 *   firing triggers. PostgreSQL's guards are `ENABLE ALWAYS` and fire.
 * - **Both: privileged DDL** — `DROP TABLE`, dropping a partition,
 *   `DROP TRIGGER`/`DISABLE TRIGGER`. The application role must not hold
 *   those privileges.
 */
export const immutable = (): MutationGuardIR => ({
	kind: "mutation_guard",
	name: "immutable",
	operations: ["update", "delete"],
	predicate: { kind: "all_rows" },
	metadata: { guard: "immutable" },
});

/**
 * Mark a table as **undeletable**: reject `DELETE` while leaving `UPDATE`
 * legal. For evidence tables that carry live bookkeeping columns which the app
 * still updates in normal operation (e.g. `events` webhook-delivery counters,
 * `provider_event_records` status lifecycle) — the row can be maintained in
 * place but never destroyed. Return it from the `defineTable` extras callback;
 * stored as the table's single {@link MutationGuardIR} and consumed by the
 * trigger emitter.
 *
 * Enforced scope: identical to {@link immutable}'s — read its limits. Every
 * one of them applies here.
 */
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

/**
 * Apply a **terminal freeze** to a table: reject `UPDATE`/`DELETE` when the
 * *old* row's `column` already holds one of `values`. Because it keys on the
 * old row, the transition *into* one of those values is still permitted; every
 * subsequent write is rejected. `values` are checked against the column's own
 * value type, so `freezeWhen(table.status, ["SUCCEEDED", "CANCELED"])` rejects
 * an out-of-domain status at compile time.
 *
 * A nullable freeze column uses `NULL` as a non-terminal value. SQL membership
 * does not treat `NULL` as a member, so a row whose old value is `NULL` remains
 * writable. `TRUNCATE` is refused unconditionally on a `freezeWhen` table:
 * MySQL cannot inspect old rows before TRUNCATE, so both targets choose the
 * conservative portable behavior rather than risk deleting terminal rows.
 */
export const freezeWhen = <TColumn extends ColumnIR>(
	column: FreezeColumnRef<TColumn>,
	values: readonly [ColumnValue<TColumn>, ...ColumnValue<TColumn>[]],
): MutationGuardIR => ({
	kind: "mutation_guard",
	name: "freeze_when",
	operations: ["update", "delete"],
	predicate: {
		kind: "old_column_in",
		column: column.name,
		values: [...values] as ExpressionValue[],
	},
	metadata: { guard: "freeze_when" },
});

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
	// ForeignKeyIR stores resolvers in an erased runtime form so the registry can
	// execute them after every plugin has contributed to the schema graph. The
	// public builder keeps the precise schema context and column compatibility.
	return (schema: RuntimeSchemaReference) =>
		resolver(schema as DefinedSchemaContext<TSchemaContext>);
};

export const foreignKey = (name: string) => ({
	columns: <const TColumns extends NonEmptyColumnRefs>(
		...columns: TColumns
	) => ({
		references: <
			const TSchemaContext extends SchemaOfColumns<TColumns>,
			const TReferenced extends Exclude<
				SchemaReferenceResult,
				undefined
			> = Exclude<SchemaReferenceResult, undefined>,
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
