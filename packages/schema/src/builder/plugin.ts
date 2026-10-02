import type {
	LooseSchemaTables,
	PluginSchemaBuilder,
	SchemaPlugin,
	TableBuilder,
	TableExtension,
} from "../engine/ir.js";

/** Declares a plugin; dependency order and artifact ownership are validated at compile time. */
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
