export type Dialect = "postgres" | "mysql";

export type ColumnDataType =
	| "id"
	| "uuid"
	| "string"
	| "text"
	| "integer"
	| "bigint"
	| "boolean"
	| "timestamp"
	| "timestamptz"
	| "date"
	| "json"
	| "decimal"
	| "enum";

export type EmptyRecord = Record<never, never>;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
	| JsonPrimitive
	| { readonly [key: string]: JsonValue }
	| readonly JsonValue[];

export type ReferentialAction =
	| "cascade"
	| "restrict"
	| "set_null"
	| "no_action";

export type SchemaOwner =
	| { kind: "app" }
	| { kind: "plugin"; name: string }
	| { kind: "orphaned_plugin"; name: string }
	| { kind: "external"; name: string };

export type DefaultValue =
	| { kind: "literal"; value: string | number | bigint | boolean | null }
	| { kind: "json"; value: JsonValue }
	| { kind: "now" };

export interface ArrayColumnIR {
	elementType: Exclude<ColumnDataType, "id">;
}
export type GeneratedValueIR = { kind: "uuidv7" };

export type OnUpdateValueIR = { kind: "runtime_now" };

export interface ColumnIR {
	kind: "column";
	name: string;
	type: ColumnDataType;
	nullable: boolean;
	primaryKey: boolean;
	unique: boolean;
	indexed: boolean;
	autoIncrement: boolean;
	default?: DefaultValue | undefined;
	length?: number | undefined;
	precision?: number | undefined;
	scale?: number | undefined;
	array?: ArrayColumnIR | undefined;
	enumName?: string | undefined;
	enumValues?: readonly string[] | undefined;
	generated?: GeneratedValueIR | undefined;
	onUpdate?: OnUpdateValueIR | undefined;
	metadata?: Record<string, unknown> | undefined;
	/**
	 * Type-level only: the shape a `json`/`jsonb` column holds, declared via
	 * `.$type<T>()`. It exists purely so row types can be specific instead of
	 * `unknown`; it carries no runtime value and no generator reads it, so it can
	 * never influence DDL.
	 */
	$typeHint?: unknown;
}

interface ColumnRefBase<TColumn extends ColumnIR, TSchemaContext> {
	kind: "column_ref";
	table?: string | undefined;
	name: string;
	propertyName?: string | undefined;
	readonly $column?: TColumn;
	readonly $schema?: TSchemaContext;
	isNull(): ExpressionIR;
	isNotNull(): ExpressionIR;
}
export type AnyColumnRef<
	TColumn extends ColumnIR = ColumnIR,
	TSchemaContext = unknown,
> = ColumnRefBase<TColumn, TSchemaContext>;

type ColumnRefPrimitive<TColumn extends ColumnIR> =
	ColumnTypeOf<TColumn> extends "integer"
		? number
		: ColumnTypeOf<TColumn> extends "id" | "bigint"
			? bigint
			: ColumnTypeOf<TColumn> extends "decimal"
				? string
				: ColumnTypeOf<TColumn> extends "boolean"
					? boolean
					: string;

type ColumnRefOperand<TColumn extends ColumnIR> =
	| ColumnRefPrimitive<TColumn>
	| AnyColumnRef
	| ExpressionIR;

type ComparableColumnRef<TColumn extends ColumnIR> = {
	eq(value: ColumnRefOperand<TColumn>): ExpressionIR;
	ne(value: ColumnRefOperand<TColumn>): ExpressionIR;
	in(values: readonly ColumnRefPrimitive<TColumn>[]): ExpressionIR;
	notIn(values: readonly ColumnRefPrimitive<TColumn>[]): ExpressionIR;
};

type OrderedColumnRef<TColumn extends ColumnIR> = {
	gt(value: ColumnRefOperand<TColumn>): ExpressionIR;
	gte(value: ColumnRefOperand<TColumn>): ExpressionIR;
	lt(value: ColumnRefOperand<TColumn>): ExpressionIR;
	lte(value: ColumnRefOperand<TColumn>): ExpressionIR;
};

type TextColumnRef = {
	like(value: string): ExpressionIR;
	matches(pattern: string): ExpressionIR;
};

type BroadColumnRef = {
	eq(value: ExpressionValue | AnyColumnRef | ExpressionIR): ExpressionIR;
	ne(value: ExpressionValue | AnyColumnRef | ExpressionIR): ExpressionIR;
	gt(value: ExpressionValue | AnyColumnRef | ExpressionIR): ExpressionIR;
	gte(value: ExpressionValue | AnyColumnRef | ExpressionIR): ExpressionIR;
	lt(value: ExpressionValue | AnyColumnRef | ExpressionIR): ExpressionIR;
	lte(value: ExpressionValue | AnyColumnRef | ExpressionIR): ExpressionIR;
	in(values: readonly ExpressionValue[]): ExpressionIR;
	notIn(values: readonly ExpressionValue[]): ExpressionIR;
	like(value: string): ExpressionIR;
	matches(pattern: string): ExpressionIR;
};

type ConcreteColumnRef<TColumn extends ColumnIR> = TColumn extends {
	array: ArrayColumnIR;
}
	? EmptyRecord
	: ColumnTypeOf<TColumn> extends "json"
		? EmptyRecord
		: ComparableColumnRef<TColumn> &
				(ColumnTypeOf<TColumn> extends
					| "id"
					| "integer"
					| "bigint"
					| "timestamp"
					| "timestamptz"
					| "date"
					| "decimal"
					? OrderedColumnRef<TColumn>
					: EmptyRecord) &
				(ColumnTypeOf<TColumn> extends "string" | "text"
					? TextColumnRef
					: EmptyRecord);

export type ColumnRef<
	TColumn extends ColumnIR = ColumnIR,
	TSchemaContext = unknown,
> = ColumnRefBase<TColumn, TSchemaContext> &
	(ColumnIR extends TColumn ? BroadColumnRef : ConcreteColumnRef<TColumn>);

export type TableContext<
	TColumns extends Record<string, ColumnIR>,
	TSchemaContext = unknown,
> = {
	[K in keyof TColumns]: ColumnRef<TColumns[K], TSchemaContext> & {
		propertyName: Extract<K, string>;
	};
};

export type SchemaTableInput =
	| TableBuilder
	| TableIR
	| Record<string, ColumnIR>;

export type ColumnsOf<TTable> =
	TTable extends TableIR<infer TColumns>
		? TColumns
		: TTable extends TableBuilder<infer TColumns>
			? TColumns
			: TTable extends Record<string, ColumnIR>
				? TTable
				: Record<string, ColumnIR>;

export type SchemaContext<TTables extends Record<string, SchemaTableInput>> = {
	[K in keyof TTables]: TableContext<
		ColumnsOf<TTables[K]>,
		SchemaContext<TTables>
	>;
};

export type LooseTableColumns = Record<string, ColumnIR>;

export interface LooseSchemaTableRegistry {
	[tableName: string]: LooseTableColumns;
}

export type LooseSchemaTables = LooseSchemaTableRegistry;
export type LooseSchemaContext = SchemaContext<LooseSchemaTables>;
export type SchemaReference = LooseSchemaContext;
export type SchemaReferenceResult =
	| AnyColumnRef
	| readonly AnyColumnRef[]
	| undefined;
export type RuntimeTableReference = TableRef<
	Record<string, ColumnIR>,
	RuntimeSchemaReference
>;
export interface RuntimeSchemaReference {
	[tableName: string]: RuntimeTableReference | undefined;
}
export type SchemaReferenceResolver<TSchemaContext = RuntimeSchemaReference> = (
	schema: TSchemaContext,
) => SchemaReferenceResult;

export interface IndexIR {
	kind: "index";
	name: string;
	columns: AnyColumnRef[];
	expressions?: ExpressionIR[] | undefined;
	where?: ExpressionIR | undefined;
	propertyName?: string | undefined;
	metadata?: Record<string, unknown> | undefined;
}

export interface UniqueIR {
	kind: "unique";
	name: string;
	columns: AnyColumnRef[];
	expressions?: ExpressionIR[] | undefined;
	where?: ExpressionIR | undefined;
	propertyName?: string | undefined;
	metadata?: Record<string, unknown> | undefined;
}

export interface ForeignKeyIR {
	kind: "foreign_key";
	name: string;
	columns: AnyColumnRef[];
	references: {
		table: string;
		columns: string[];
	};
	referenceResolver?: SchemaReferenceResolver | undefined;
	onDelete?: ReferentialAction | undefined;
	// set_null is valid for on update on both targets; set_default is not
	// representable in ReferentialAction at all (MySQL InnoDB rejects it).
	onUpdate?: ReferentialAction | undefined;
	propertyName?: string | undefined;
	metadata?: Record<string, unknown> | undefined;
}

export interface CheckIR {
	kind: "check";
	name: string;
	expression: ExpressionIR;
	propertyName?: string | undefined;
	metadata?: Record<string, unknown> | undefined;
}

/**
 * A write operation a {@link MutationGuardIR} can reject. The emitted trigger
 * fires `BEFORE <operations>` (e.g. `BEFORE DELETE` or `BEFORE UPDATE OR
 * DELETE`).
 */
export type MutationGuardOperation = "update" | "delete";

/**
 * The predicate a {@link MutationGuardIR} evaluates against the row being
 * mutated to decide whether the guarded operation is rejected.
 *
 * - `all_rows` — reject every guarded operation regardless of row contents
 *   (whole-table append-only). Emitted by {@link immutable} and
 *   {@link undeletable}.
 * - `old_column_in` — reject only when the *old* row's `column` holds one of
 *   `values` (a row-conditional terminal freeze). Emitted by {@link freezeWhen}.
 *   `column` is the physical column name (e.g. `"status"`), so a single trigger
 *   emitter can read `OLD.<column>` directly.
 */
export type MutationGuardPredicate =
	| { kind: "all_rows" }
	| {
			kind: "old_column_in";
			column: string;
			values: readonly ExpressionValue[];
	  };

/**
 * Table-level append-only / freeze directive. Exactly one node per table drives
 * exactly one trigger emitter (per dialect): the emitter fires
 * `BEFORE <operations>` and raises when `predicate` matches the old row.
 * Produced by the {@link immutable}, {@link undeletable}, and {@link freezeWhen}
 * DSL helpers and stored on {@link TableIR.mutationGuard}.
 *
 * - {@link immutable} → `operations: ["update", "delete"]`, `all_rows`.
 * - {@link undeletable} → `operations: ["delete"]`, `all_rows` (UPDATE stays
 *   legal — for evidence tables with live bookkeeping columns).
 * - {@link freezeWhen} → `operations: ["update", "delete"]`, `old_column_in`.
 */
export interface MutationGuardIR {
	kind: "mutation_guard";
	name: string;
	operations: readonly MutationGuardOperation[];
	predicate: MutationGuardPredicate;
	propertyName?: string | undefined;
	metadata?: Record<string, unknown> | undefined;
}

export type TableExtraIR =
	| IndexIR
	| UniqueIR
	| ForeignKeyIR
	| CheckIR
	| MutationGuardIR;
export type DeferredTableExtraIR = {
	$irForTable(table: TableRef<Record<string, ColumnIR>, unknown>): TableExtraIR;
};
export type TableExtraInput =
	| TableExtraIR
	| { $ir(): TableExtraIR }
	| DeferredTableExtraIR;

export interface TableIR<
	TColumns extends Record<string, ColumnIR> = Record<string, ColumnIR>,
> {
	kind: "table";
	name: string;
	schemaKey?: string | undefined;
	columns: TColumns;
	indexes: IndexIR[];
	uniques: UniqueIR[];
	foreignKeys: ForeignKeyIR[];
	checks: CheckIR[];
	/**
	 * At most one append-only / freeze directive for the table. Absent for
	 * ordinary mutable operational tables; present for immutable record tables
	 * and terminal-freeze tables. Consumed by the trigger emitter.
	 */
	mutationGuard?: MutationGuardIR | undefined;
	owner?: SchemaOwner | undefined;
	ownership?: TableOwnershipIR | undefined;
	metadata?: Record<string, unknown> | undefined;
}

export interface TableOwnershipIR {
	columns: Record<string, SchemaOwner>;
	indexes: Record<string, SchemaOwner>;
	uniques: Record<string, SchemaOwner>;
	foreignKeys: Record<string, SchemaOwner>;
	checks: Record<string, SchemaOwner>;
}

export interface SchemaIR<
	TTables extends Record<string, SchemaTableInput> = Record<string, TableIR>,
> {
	kind: "schema";
	tables: TableIR[];
	issues: SchemaIssue[];
	readonly $tables?: TTables | undefined;
	schemaVersion?: string | undefined;
}

export type SchemaInput = SchemaIR | Record<string, TableBuilder | TableIR>;

export interface SchemaIssue {
	level: "error" | "warning";
	code: string;
	message: string;
	cause?: unknown;
	table?: string | undefined;
	column?: string | undefined;
	plugin?: string | undefined;
	provider?: string | undefined;
	adapter?: string | undefined;
	invariant?: string | undefined;
	constraint?: string | undefined;
	index?: string | undefined;
}

export interface PrintResult {
	dialect: Dialect;
	sql: string[];
}

export type ExpressionValue = string | number | bigint | boolean | null;

export type ExpressionIR =
	| { kind: "column"; table?: string | undefined; name: string }
	| { kind: "value"; value: ExpressionValue }
	| {
			kind: "binary";
			operator: "=" | "!=" | ">" | ">=" | "<" | "<=";
			left: ExpressionIR;
			right: ExpressionIR;
	  }
	| { kind: "logical"; operator: "and" | "or"; expressions: ExpressionIR[] }
	| { kind: "not"; expression: ExpressionIR }
	| { kind: "is_null"; expression: ExpressionIR }
	| { kind: "is_not_null"; expression: ExpressionIR }
	| { kind: "in"; expression: ExpressionIR; values: ExpressionValue[] }
	| { kind: "not_in"; expression: ExpressionIR; values: ExpressionValue[] }
	| { kind: "like"; expression: ExpressionIR; pattern: string }
	| { kind: "matches"; expression: ExpressionIR; pattern: string };

export type TableRef<
	TColumns extends Record<string, ColumnIR>,
	TSchemaContext = unknown,
> = {
	[K in keyof TColumns]: ColumnRef<TColumns[K], TSchemaContext> & {
		propertyName: Extract<K, string>;
	};
};

export type ColumnTypeOf<T extends ColumnIR> = T extends { type: infer TType }
	? TType
	: never;
export type MergeColumn<
	T extends ColumnIR,
	TPatch extends Partial<ColumnIR>,
> = ColumnIR & Omit<T, keyof TPatch> & TPatch;

type LiteralDefaultValueForColumn<T extends ColumnIR> =
	ColumnTypeOf<T> extends "string" | "uuid"
		? string
		: ColumnTypeOf<T> extends "integer"
			? number
			: ColumnTypeOf<T> extends "bigint"
				? bigint
				: ColumnTypeOf<T> extends "decimal"
					? string
					: ColumnTypeOf<T> extends "boolean"
						? boolean
						: ColumnTypeOf<T> extends "enum"
							? T["enumValues"] extends readonly string[]
								? Extract<T["enumValues"][number], string>
								: string
							: never;

export type DefaultValueForColumn<T extends ColumnIR> =
	ColumnTypeOf<T> extends "json" ? JsonValue : LiteralDefaultValueForColumn<T>;

export type DefaultColumnPatch<T extends ColumnIR> =
	ColumnTypeOf<T> extends "json"
		? { default: { kind: "json"; value: JsonValue } }
		: {
				default: {
					kind: "literal";
					value: LiteralDefaultValueForColumn<T>;
				};
			};

type UniqueCapableType = Exclude<ColumnDataType, "text" | "json" | "id">;
type IndexCapableType = Exclude<ColumnDataType, "text" | "json" | "id">;
type DefaultCapableType =
	| "string"
	| "uuid"
	| "integer"
	| "bigint"
	| "decimal"
	| "boolean"
	| "enum"
	| "json";
type AutoIncrementCapableType = "integer" | "bigint";

export interface BaseColumnBuilder<T extends ColumnIR = ColumnIR> {
	readonly kind: "column_builder";
	readonly column: T;
	notNull(): ColumnBuilder<MergeColumn<T, { nullable: false }>>;
	nullable(): ColumnBuilder<MergeColumn<T, { nullable: true }>>;
	primaryKey(): ColumnBuilder<
		MergeColumn<T, { primaryKey: true; nullable: false }>
	>;
	$ir(): T;
}

/**
 * `.$type<T>()` on a document column. Storage sees the same JSON either way —
 * this only tells the row types what shape to expect, replacing `unknown` with
 * something call sites can actually use.
 */
type TypeHintColumnBuilder<T extends ColumnIR> =
	ColumnTypeOf<T> extends "json"
		? { $type<TValue>(): ColumnBuilder<MergeColumn<T, { $typeHint: TValue }>> }
		: EmptyRecord;

type UniqueColumnBuilder<T extends ColumnIR> =
	ColumnTypeOf<T> extends UniqueCapableType
		? { unique(): ColumnBuilder<MergeColumn<T, { unique: true }>> }
		: EmptyRecord;
type IndexColumnBuilder<T extends ColumnIR> =
	ColumnTypeOf<T> extends IndexCapableType
		? { index(): ColumnBuilder<MergeColumn<T, { indexed: true }>> }
		: EmptyRecord;

type DefaultColumnBuilder<T extends ColumnIR> =
	ColumnTypeOf<T> extends DefaultCapableType
		? {
				default(
					value: DefaultValueForColumn<T>,
				): ColumnBuilder<MergeColumn<T, DefaultColumnPatch<T>>>;
			}
		: EmptyRecord;

type DefaultNowColumnBuilder<T extends ColumnIR> =
	ColumnTypeOf<T> extends "timestamp" | "timestamptz"
		? {
				defaultNow(): ColumnBuilder<
					MergeColumn<T, { default: { kind: "now" } }>
				>;
				runtimeOnUpdateNow(): ColumnBuilder<
					MergeColumn<T, { onUpdate: { kind: "runtime_now" } }>
				>;
			}
		: EmptyRecord;

type RuntimeDefaultUuidV7ColumnBuilder<T extends ColumnIR> =
	ColumnTypeOf<T> extends "uuid"
		? {
				runtimeDefaultUuidV7(): ColumnBuilder<
					MergeColumn<T, { generated: { kind: "uuidv7" } }>
				>;
			}
		: EmptyRecord;

type AutoIncrementColumnBuilder<T extends ColumnIR> =
	ColumnTypeOf<T> extends AutoIncrementCapableType
		? {
				autoIncrement(): ColumnBuilder<
					MergeColumn<T, { autoIncrement: true; nullable: false }>
				>;
			}
		: EmptyRecord;

export type ColumnBuilder<T extends ColumnIR = ColumnIR> =
	BaseColumnBuilder<T> &
		UniqueColumnBuilder<T> &
		IndexColumnBuilder<T> &
		DefaultColumnBuilder<T> &
		DefaultNowColumnBuilder<T> &
		RuntimeDefaultUuidV7ColumnBuilder<T> &
		AutoIncrementColumnBuilder<T> &
		TypeHintColumnBuilder<T>;

export type ColumnInput = ColumnIR | ColumnBuilder;

export type NormalizeColumnInputs<
	TColumnsInput extends Record<string, ColumnInput> | undefined,
> =
	TColumnsInput extends Record<string, ColumnInput>
		? {
				[K in keyof TColumnsInput]: TColumnsInput[K] extends ColumnBuilder<
					infer TColumn
				>
					? TColumn
					: TColumnsInput[K] extends ColumnIR
						? TColumnsInput[K]
						: ColumnIR;
			}
		: EmptyRecord;

export type MergeColumns<
	TBase extends Record<string, ColumnIR>,
	TExtension extends Record<string, ColumnIR>,
> = keyof TExtension extends never
	? TBase
	: Omit<TBase, keyof TExtension> & TExtension;

export interface TableBuilder<
	TColumns extends Record<string, ColumnIR> = Record<string, ColumnIR>,
> extends TableIR<TColumns> {
	$ir(): TableIR<TColumns>;
}

export interface SchemaPlugin<
	TName extends string = string,
	TDependsOn extends readonly string[] = readonly string[],
	TTables extends Record<string, TableBuilder> = EmptyRecord,
	TExtensions extends Record<string, TableExtension> = EmptyRecord,
> {
	name: TName;
	dependsOn?: TDependsOn | undefined;
	tables?: ((schema: PluginSchemaBuilder) => TTables) | undefined;
	extend?: ((schema: PluginSchemaBuilder) => TExtensions) | undefined;
}

type BivariantSchemaCallback<TArgument, TResult> = {
	bivarianceHack(argument: TArgument): TResult;
}["bivarianceHack"];

export interface TableExtension<
	TColumns extends Record<string, ColumnIR> = Record<string, ColumnIR>,
	TExtensionColumns extends Record<string, ColumnIR> = TColumns,
> {
	columns?: Record<string, ColumnInput> | undefined;
	extras?:
		| BivariantSchemaCallback<
				TableRef<TColumns>,
				Record<string, TableExtraInput> | TableExtraInput[]
		  >
		| undefined;
	readonly $extensionColumns?: TExtensionColumns | undefined;
}

export interface PluginSchemaBuilder<
	TAvailableTables extends Record<string, SchemaTableInput> = LooseSchemaTables,
> {
	table<TColumnsInput extends Record<string, ColumnInput>>(
		name: string,
		columns: TColumnsInput,
		extras?:
			| ((table: {
					[K in keyof NormalizeColumnInputs<TColumnsInput>]: ColumnRef<
						NormalizeColumnInputs<TColumnsInput>[K],
						SchemaContext<TAvailableTables>
					> & { propertyName: Extract<K, string> };
			  }) => Record<string, TableExtraInput> | TableExtraInput[])
			| undefined,
	): TableBuilder<NormalizeColumnInputs<TColumnsInput>>;
	extendTable<
		TName extends Extract<keyof TAvailableTables, string>,
		TColumnsInput extends Record<string, ColumnInput> | undefined = undefined,
	>(
		name: TName,
		extension: {
			columns?: TColumnsInput | undefined;
			extras?:
				| ((table: {
						[
							K in keyof MergeColumns<
								ColumnsOf<TAvailableTables[TName]>,
								NormalizeColumnInputs<TColumnsInput>
							>
						]: ColumnRef<
							MergeColumns<
								ColumnsOf<TAvailableTables[TName]>,
								NormalizeColumnInputs<TColumnsInput>
							>[K],
							SchemaContext<TAvailableTables>
						> & { propertyName: Extract<K, string> };
				  }) => Record<string, TableExtraInput> | TableExtraInput[])
				| undefined;
		},
	): TableExtension<
		MergeColumns<
			ColumnsOf<TAvailableTables[TName]>,
			NormalizeColumnInputs<TColumnsInput>
		>,
		NormalizeColumnInputs<TColumnsInput>
	>;
}

export type PluginTablesOf<TPlugin> = TPlugin extends {
	tables?: ((schema: PluginSchemaBuilder) => infer TTables) | undefined;
}
	? TTables extends Record<string, TableBuilder>
		? TTables
		: EmptyRecord
	: EmptyRecord;

export type PluginExtensionsOf<TPlugin> = TPlugin extends {
	extend?: ((schema: PluginSchemaBuilder) => infer TExtensions) | undefined;
}
	? TExtensions extends Record<string, TableExtension>
		? TExtensions
		: EmptyRecord
	: EmptyRecord;

type ExtensionColumnsOf<TExtension> = TExtension extends {
	readonly $extensionColumns?: infer TColumns;
}
	? NonNullable<TColumns> extends Record<string, ColumnIR>
		? NonNullable<TColumns>
		: EmptyRecord
	: TExtension extends TableExtension<infer TColumns>
		? TColumns
		: EmptyRecord;

export type ApplyPluginExtensions<
	TTables extends Record<string, SchemaTableInput>,
	TExtensions extends Record<string, TableExtension>,
> = {
	[K in keyof TTables]: K extends keyof TExtensions
		? TableIR<
				MergeColumns<ColumnsOf<TTables[K]>, ExtensionColumnsOf<TExtensions[K]>>
			>
		: TTables[K];
};

export type ComposePlugins<
	TTables extends Record<string, SchemaTableInput>,
	TPlugins extends readonly SchemaPlugin[],
> = TPlugins extends readonly [infer TFirst, ...infer TRest]
	? TFirst extends SchemaPlugin
		? TRest extends readonly SchemaPlugin[]
			? ComposePlugins<
					ApplyPluginExtensions<
						TTables & PluginTablesOf<TFirst>,
						Extract<PluginExtensionsOf<TFirst>, Record<string, TableExtension>>
					>,
					TRest
				>
			: ApplyPluginExtensions<
					TTables & PluginTablesOf<TFirst>,
					Extract<PluginExtensionsOf<TFirst>, Record<string, TableExtension>>
				>
		: TTables
	: TTables;

export type SchemaTablesOf<TSchema> =
	TSchema extends SchemaIR<infer TTables>
		? TTables
		: TSchema extends {
					tables: infer TTables extends Record<string, SchemaTableInput>;
					plugins?: infer TPlugins;
			  }
			? TPlugins extends readonly SchemaPlugin[]
				? ComposePlugins<TTables, TPlugins>
				: TTables
			: TSchema extends Record<string, SchemaTableInput>
				? TSchema
				: EmptyRecord;

export type SchemaContextOf<TSchema> = SchemaContext<SchemaTablesOf<TSchema>>;

/**
 * The TypeScript value a single column holds, ignoring nullability and arrays.
 *
 * Every `ColumnDataType` must appear here. A missing branch falls through to
 * `never`, which is not a loud failure: a nullable column then infers as
 * exactly `null` and a required one as `never`, both of which look like
 * ordinary types at the call site while carrying no information.
 */
export type ColumnScalarValue<TColumn extends ColumnIR> =
	TColumn["type"] extends "id" | "bigint"
		? bigint
		: TColumn["type"] extends "uuid" | "string" | "text"
			? string
			: TColumn["type"] extends "integer"
				? number
				: TColumn["type"] extends "boolean"
					? boolean
					: TColumn["type"] extends "timestamp" | "timestamptz"
						? Date
						: TColumn["type"] extends "date"
							? string
							: TColumn["type"] extends "json"
								? unknown extends TColumn["$typeHint"]
									? unknown
									: TColumn["$typeHint"]
								: TColumn["type"] extends "decimal"
									? string
									: TColumn["type"] extends "enum"
										? TColumn["enumValues"] extends readonly string[]
											? TColumn["enumValues"][number]
											: string
										: never;

/** The value a column holds, accounting for `.array()`. */
export type ColumnValue<TColumn extends ColumnIR> =
	TColumn["array"] extends ArrayColumnIR
		? ColumnScalarValue<TColumn>[]
		: ColumnScalarValue<TColumn>;

export type SelectColumnValue<TColumn extends ColumnIR> =
	TColumn["nullable"] extends true
		? ColumnValue<TColumn> | null
		: ColumnValue<TColumn>;

/**
 * Keys an adapter caller may omit when inserting: the value is nullable, has a
 * database default, is generated by the runtime adapter, or auto-increments.
 * A raw SQL caller must supply runtime-generated values before executing DML.
 */
type OptionalInsertKeys<TColumns extends Record<string, ColumnIR>> = {
	[K in keyof TColumns]: TColumns[K]["nullable"] extends true
		? K
		: TColumns[K]["default"] extends DefaultValue
			? K
			: TColumns[K]["generated"] extends GeneratedValueIR
				? K
				: TColumns[K]["autoIncrement"] extends true
					? K
					: never;
}[keyof TColumns];

export type InferSelect<TTable extends TableIR> = {
	[K in keyof TTable["columns"]]: SelectColumnValue<TTable["columns"][K]>;
};

export type InferInsert<TTable extends TableIR> = {
	[
		K in Exclude<keyof TTable["columns"], OptionalInsertKeys<TTable["columns"]>>
	]: SelectColumnValue<TTable["columns"][K]>;
} & {
	[K in OptionalInsertKeys<TTable["columns"]>]?: SelectColumnValue<
		TTable["columns"][K]
	>;
};

/**
 * A row as an **adapter** returns it: keyed by physical column name.
 *
 * `InferSelect` keys by the property names in the table definition, which is
 * what an author writing the definition thinks in. Storage does not know those
 * names — it knows `phone_number`, not `phoneNumber` — so an adapter that is
 * not an ORM (raw SQL, a document store, an HTTP backend) has only the physical
 * name to return. Keying the row contract that way is what keeps it portable:
 * it is the one naming an adapter can always honour without adopting someone
 * else's mapping conventions.
 */
type InferPhysicalSelectColumns<TColumns extends Record<string, ColumnIR>> = {
	[
		K in keyof TColumns as TColumns[K] extends {
			name: infer TName extends string;
		}
			? TName
			: never
	]: SelectColumnValue<TColumns[K]>;
};

export type InferPhysicalSelect<TTable extends TableIR> =
	TTable extends TableIR<infer TColumns>
		? InferPhysicalSelectColumns<TColumns>
		: never;

type InferPhysicalInsertColumns<TColumns extends Record<string, ColumnIR>> = {
	[
		K in Exclude<
			keyof TColumns,
			OptionalInsertKeys<TColumns>
		> as TColumns[K] extends { name: infer TName extends string }
			? TName
			: never
	]: SelectColumnValue<TColumns[K]>;
} & {
	[
		K in OptionalInsertKeys<TColumns> as TColumns[K] extends {
			name: infer TName extends string;
		}
			? TName
			: never
	]?: SelectColumnValue<TColumns[K]>;
};

/** Insert payload keyed by physical column name. See {@link InferPhysicalSelect}. */
export type InferPhysicalInsert<TTable extends TableIR> =
	TTable extends TableIR<infer TColumns>
		? InferPhysicalInsertColumns<TColumns>
		: never;
