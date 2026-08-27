/**
 * Re-export the types required to author schemas. Storage and compiler IR stay
 * internal so declarations do not depend on generator implementation.
 */
export type {
	AnyColumnRef,
	ApplyPluginExtensions,
	BaseColumnBuilder,
	ColumnBuilder,
	ColumnInput,
	ColumnRef,
	ColumnsOf,
	ColumnValue,
	ComposePlugins,
	ExpressionIR,
	ExpressionValue,
	InferInsert,
	InferPhysicalInsert,
	InferPhysicalSelect,
	InferSelect,
	PluginExtensionsOf,
	PluginSchemaBuilder,
	PluginTablesOf,
	SchemaContext,
	SchemaContextOf,
	SchemaPlugin,
	SchemaTableInput,
	SchemaTablesOf,
	SelectColumnValue,
	TableBuilder,
	TableContext,
	TableExtension,
	TableExtraInput,
	TableRef,
} from "../engine/ir.js";
export * from "./column.js";
export * from "./constraints.js";
export {
	and,
	asExpression,
	col,
	eq,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	like,
	lt,
	lte,
	matches,
	ne,
	not,
	notInArray,
	or,
	val,
} from "./expressions.js";
export * from "./plugin.js";
export * from "./table.js";
