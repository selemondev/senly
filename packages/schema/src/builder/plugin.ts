import type {
	LooseSchemaTables,
	PluginSchemaBuilder,
	SchemaPlugin,
	TableBuilder,
	TableExtension,
} from "../engine/ir.js";

/**
 * Declare a named schema contribution with optional dependencies, tables, and
 * extensions. The compiler orders dependencies and validates artifact
 * ownership when it consumes the returned definition.
 */
export const definePlugin = <
	const TName extends string,
	const TDependsOn extends readonly string[] = readonly string[],
	TTables extends Record<string, TableBuilder> = Record<never, never>,
	TExtensions extends Record<string, TableExtension> = Record<never, never>,
>(plugin: {
	name: TName;
	dependsOn?: TDependsOn;
	tables?: (schema: PluginSchemaBuilder<LooseSchemaTables>) => TTables;
	extend?: (schema: PluginSchemaBuilder<LooseSchemaTables>) => TExtensions;
}): SchemaPlugin<TName, TDependsOn, TTables, TExtensions> => plugin;
