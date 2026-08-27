import type {
	LooseSchemaTables,
	PluginSchemaBuilder,
	SchemaPlugin,
	TableBuilder,
	TableExtension,
} from "@/engine/ir";

/**
 * Declare a schema plugin: a named unit that contributes tables and/or extends
 * existing tables. This is the entry point third-party authors use to ship
 * schema alongside a Senly plugin. The returned value is the plugin definition
 * itself, the compiler consumes it at `buildSchema`.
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
