import type {
	ColumnBuilder,
	ColumnDataType,
	ColumnIR,
	DefaultColumnPatch,
	DefaultValueForColumn,
	MergeColumn,
} from "../engine/ir.js";
import { immutableSnapshot } from "../internal/snapshot.js";

const COLUMN_BUILDER = Symbol("column-builder");

type NewColumn<TType extends ColumnDataType, TName extends string = string> = {
	kind: "column";
	/**
	 * Physical column name, kept as a literal so row types can be keyed by it.
	 * Adapters return rows keyed by the physical name — that is the portable
	 * contract, since an adapter that is not an ORM has no other name to use.
	 */
	name: TName;
	type: TType;
	nullable: true;
	primaryKey: false;
	unique: false;
	indexed: false;
	autoIncrement: false;
	default?: ColumnIR["default"];
	length?: number;
	precision?: number;
	scale?: number;
	enumName?: string;
	enumValues?: readonly string[];
	generated?: ColumnIR["generated"];
	onUpdate?: ColumnIR["onUpdate"];
	metadata?: ColumnIR["metadata"];
};

type IdColumn<TName extends string = string> = {
	kind: "column";
	name: TName;
	type: "id";
	nullable: false;
	primaryKey: true;
	unique: false;
	indexed: false;
	autoIncrement: true;
};

type EnumColumn<
	TValues extends readonly [string, ...string[]],
	TName extends string = string,
> = {
	kind: "column";
	name: TName;
	type: "enum";
	nullable: true;
	primaryKey: false;
	unique: false;
	indexed: false;
	autoIncrement: false;
	enumName?: string;
	enumValues: TValues;
	length?: number;
};

const uniqueCapable = new Set<ColumnDataType>([
	"uuid",
	"string",
	"integer",
	"bigint",
	"boolean",
	"timestamp",
	"timestamptz",
	"date",
	"decimal",
	"enum",
]);

const defaultCapable = new Set<ColumnDataType>([
	"uuid",
	"string",
	"integer",
	"bigint",
	"boolean",
	"decimal",
	"enum",
	"json",
]);

const autoIncrementCapable = new Set<ColumnDataType>(["integer", "bigint"]);

type RuntimeColumnBuilder<T extends ColumnIR> = {
	readonly [COLUMN_BUILDER]: true;
	readonly kind: "column_builder";
	readonly column: T;
	notNull(): ColumnBuilder<MergeColumn<T, { nullable: false }>>;
	nullable(): ColumnBuilder<MergeColumn<T, { nullable: true }>>;
	primaryKey(): ColumnBuilder<
		MergeColumn<T, { primaryKey: true; nullable: false }>
	>;
	/** Installed only for JSON; see the capability table below. */
	$type?: <TValue>() => ColumnBuilder<MergeColumn<T, { $typeHint: TValue }>>;
	unique?: () => ColumnBuilder<MergeColumn<T, { unique: true }>>;
	index?: () => ColumnBuilder<MergeColumn<T, { indexed: true }>>;
	default?: (
		value: DefaultValueForColumn<T>,
	) => ColumnBuilder<MergeColumn<T, DefaultColumnPatch<T>>>;
	defaultNow?: () => ColumnBuilder<
		MergeColumn<T, { default: { kind: "now" } }>
	>;
	runtimeOnUpdateNow?: () => ColumnBuilder<
		MergeColumn<T, { onUpdate: { kind: "runtime_now" } }>
	>;
	runtimeDefaultUuidV7?: () => ColumnBuilder<
		MergeColumn<T, { generated: { kind: "uuidv7" } }>
	>;
	autoIncrement?: () => ColumnBuilder<
		MergeColumn<T, { autoIncrement: true; nullable: false }>
	>;
	$ir(): T;
};

type ColumnBuilderMarker = {
	readonly [COLUMN_BUILDER]?: unknown;
};

type ColumnPatch = Partial<Omit<ColumnIR, "kind" | "name" | "type">>;

const castBuilder = <T extends ColumnIR>(
	builder: RuntimeColumnBuilder<T>,
): ColumnBuilder<T> =>
	// ColumnBuilder is intentionally capability-based. Runtime method installation follows
	// the same capability tables, so this single cast connects the dynamic object shape to
	// the conditional TypeScript type without spreading assertions through each method.
	builder as unknown as ColumnBuilder<T>;

const createBuilder = <T extends ColumnIR>(column: T): ColumnBuilder<T> => {
	const next = <const TPatch extends ColumnPatch>(
		patch: TPatch,
	): ColumnBuilder<MergeColumn<T, TPatch>> =>
		createBuilder({ ...column, ...patch } as MergeColumn<T, TPatch>);

	const builder: RuntimeColumnBuilder<T> = {
		[COLUMN_BUILDER]: true,
		kind: "column_builder",
		column,
		notNull: () => next({ nullable: false }),
		nullable: () => {
			// The capability type hides this chain, but JavaScript and erased callers
			// still need the runtime guard to preserve primary-key non-nullability.
			if (column.primaryKey) {
				throw new Error(
					`nullable_primary_key: column "${column.name}" is already a primary key. A primary-key column is never nullable on either target — drop .nullable() or .primaryKey().`,
				);
			}
			return next({ nullable: true });
		},
		primaryKey: () => next({ primaryKey: true, nullable: false }),
		$ir: () => immutableSnapshot(column),
	};

	if (!column.array && uniqueCapable.has(column.type)) {
		builder.unique = () => next({ unique: true });
		builder.index = () => next({ indexed: true });
	}

	if (defaultCapable.has(column.type)) {
		builder.default = (value: DefaultValueForColumn<T>) =>
			next({
				default:
					column.type === "json"
						? { kind: "json", value }
						: { kind: "literal", value },
			} as DefaultColumnPatch<T>);
	}

	if (
		!column.array &&
		(column.type === "timestamp" || column.type === "timestamptz")
	) {
		builder.defaultNow = () => next({ default: { kind: "now" } });
		builder.runtimeOnUpdateNow = () =>
			next({ onUpdate: { kind: "runtime_now" } });
	}

	if (!column.array && column.type === "uuid") {
		builder.runtimeDefaultUuidV7 = () =>
			next({ generated: { kind: "uuidv7" } });
	}

	if (column.type === "json") {
		// Type-level only: returns the same column untouched, so the declared shape
		// can never reach the IR the generators read and never affects DDL.
		builder.$type = <TValue>() =>
			builder as unknown as ColumnBuilder<
				MergeColumn<T, { $typeHint: TValue }>
			>;
	}

	if (!column.array && autoIncrementCapable.has(column.type)) {
		builder.autoIncrement = () =>
			next({ autoIncrement: true, nullable: false });
	}

	return castBuilder<T>(builder);
};

export const createColumn = <
	const TType extends ColumnDataType,
	const TName extends string,
>(
	name: TName,
	type: TType,
	options: Partial<
		Pick<
			ColumnIR,
			| "enumName"
			| "enumValues"
			| "generated"
			| "length"
			| "metadata"
			| "onUpdate"
			| "precision"
			| "scale"
		>
	> = {},
): ColumnBuilder<NewColumn<TType, TName>> => {
	const has = (key: keyof typeof options): boolean =>
		options[key] !== undefined;
	const refuse = (option: string, applies: string): never => {
		throw new Error(
			`invalid_column_option: "${option}" does not apply to ${type} columns. It applies to: ${applies}.`,
		);
	};
	if (has("length") && type !== "string" && type !== "enum") {
		refuse("length", "string() and enum()");
	}
	if ((has("precision") || has("scale")) && type !== "decimal") {
		refuse("precision/scale", "decimal()");
	}
	if ((has("enumName") || has("enumValues")) && type !== "enum") {
		refuse("enumName/enumValues", "column.enum()/column.enumOf()");
	}
	if (has("generated") && type !== "uuid") {
		refuse("generated", "uuid() via runtimeDefaultUuidV7()");
	}
	if (has("onUpdate") && type !== "timestamp" && type !== "timestamptz") {
		refuse("onUpdate", "timestamp()/timestamptz() via runtimeOnUpdateNow()");
	}
	const column: NewColumn<TType, TName> = {
		kind: "column",
		name,
		type,
		nullable: true,
		primaryKey: false,
		unique: false,
		indexed: false,
		autoIncrement: false,
	};
	if (options.length !== undefined) column.length = options.length;
	if (options.precision !== undefined) column.precision = options.precision;
	if (options.scale !== undefined) column.scale = options.scale;
	if (options.enumName !== undefined) column.enumName = options.enumName;
	if (options.enumValues !== undefined) column.enumValues = options.enumValues;
	if (options.generated !== undefined) column.generated = options.generated;
	if (options.onUpdate !== undefined) column.onUpdate = options.onUpdate;
	if (options.metadata !== undefined) column.metadata = options.metadata;
	return createBuilder(column);
};

const maxCharacterLength = (values: readonly string[]): number => {
	let maximum = 0;
	for (const value of values) {
		let length = 0;
		for (const _character of value) length += 1;
		if (length > maximum) maximum = length;
	}
	return maximum;
};

export type ColumnOptions = { metadata?: Record<string, unknown> };
/** `uuid` additionally accepts the runtime-generated marker. */
export type UuidColumnOptions = ColumnOptions & {
	generated?: { kind: "uuidv7" };
};
/** Temporal columns additionally accept the runtime on-update marker. */
export type TemporalColumnOptions = ColumnOptions & {
	onUpdate?: { kind: "runtime_now" };
};

export const column = {
	id: <const TName extends string = "id">(name: TName = "id" as TName) =>
		createBuilder({
			kind: "column",
			name,
			type: "id",
			nullable: false,
			primaryKey: true,
			unique: false,
			indexed: false,
			autoIncrement: true,
		} satisfies IdColumn<TName>),
	uuid: <const TName extends string>(
		name: TName,
		options: UuidColumnOptions = {},
	) => createColumn(name, "uuid", options),
	string: <const TName extends string>(
		name: TName,
		options: { length: number },
	) => createColumn(name, "string", { length: options.length }),
	text: <const TName extends string>(
		name: TName,
		options: ColumnOptions = {},
	) => createColumn(name, "text", options),
	integer: <const TName extends string>(
		name: TName,
		options: ColumnOptions = {},
	) => createColumn(name, "integer", options),
	bigint: <const TName extends string>(
		name: TName,
		options: ColumnOptions = {},
	) => createColumn(name, "bigint", options),
	boolean: <const TName extends string>(
		name: TName,
		options: ColumnOptions = {},
	) => createColumn(name, "boolean", options),
	timestamp: <const TName extends string>(
		name: TName,
		options: TemporalColumnOptions = {},
	) => createColumn(name, "timestamp", options),
	// Timezone-aware timestamp. PostgreSQL renders `timestamp(6) with time zone`;
	// MySQL renders `datetime(6)`. The required UTC session and generated domain
	// checks preserve the shared temporal contract on both targets.
	timestamptz: <const TName extends string>(
		name: TName,
		options: TemporalColumnOptions = {},
	) => createColumn(name, "timestamptz", options),
	date: <const TName extends string>(
		name: TName,
		options: ColumnOptions = {},
	) => createColumn(name, "date", options),
	json: <const TName extends string>(
		name: TName,
		options: ColumnOptions = {},
	) => createColumn(name, "json", options),
	decimal: <const TName extends string>(
		name: TName,
		options: { precision: number; scale: number },
	) => createColumn(name, "decimal", options),
	/**
	 * An enum column declared from a TypeScript enum (or any const string map).
	 *
	 * `enum` infers a literal union, which does not unify with a nominal TS
	 * string enum — so a row value would not be assignable to a domain type that
	 * uses one, even though they describe the same values. Declaring the column
	 * from the enum itself makes the row type *be* the domain type, and makes the
	 * two impossible to drift apart. The emitted DDL is identical: the values are
	 * `Object.values(...)`, in declaration order.
	 */
	enumOf: <
		const TEnum extends Record<string, string>,
		const TName extends string,
	>(
		name: TName,
		values: keyof TEnum extends never ? never : TEnum,
		options: { enumName?: string; length?: number } = {},
	) => {
		const enumValues = Object.values(values) as unknown as readonly [
			TEnum[keyof TEnum],
			...TEnum[keyof TEnum][],
		];
		if (enumValues.length === 0) {
			throw new Error(
				"invalid_enum_values: enumOf() requires at least one value.",
			);
		}
		return createBuilder({
			kind: "column",
			name,
			type: "enum",
			nullable: true,
			primaryKey: false,
			unique: false,
			indexed: false,
			autoIncrement: false,
			enumName: options.enumName ?? `${name}_enum`,
			enumValues,
			length: options.length ?? maxCharacterLength(enumValues),
		} satisfies EnumColumn<
			readonly [TEnum[keyof TEnum], ...TEnum[keyof TEnum][]],
			TName
		>);
	},

	enum: <
		const TValues extends readonly [string, ...string[]],
		const TName extends string,
	>(
		name: TName,
		values: TValues,
		options: { enumName?: string; length?: number } = {},
	) =>
		createBuilder({
			kind: "column",
			name,
			type: "enum",
			nullable: true,
			primaryKey: false,
			unique: false,
			indexed: false,
			autoIncrement: false,
			enumName: options.enumName ?? `${name}_enum`,
			enumValues: values,
			length: options.length ?? maxCharacterLength(values),
		} satisfies EnumColumn<TValues, TName>),
};

export const id = column.id;
export const uuid = column.uuid;
export const string = column.string;
export const text = column.text;
export const integer = column.integer;
export const bigint = column.bigint;
export const boolean = column.boolean;
export const timestamp = column.timestamp;
export const timestamptz = column.timestamptz;
export const date = column.date;
export const json = column.json;
export const decimal = column.decimal;
export const enumColumn = column.enum;

export const isColumnBuilder = (value: unknown): value is ColumnBuilder =>
	typeof value === "object" &&
	value !== null &&
	(value as ColumnBuilderMarker)[COLUMN_BUILDER] === true;

export const toColumnIR = (value: ColumnIR | ColumnBuilder): ColumnIR =>
	isColumnBuilder(value) ? value.$ir() : value;
