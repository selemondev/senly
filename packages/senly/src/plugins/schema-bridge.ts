/**
 * Converts runtime plugin manifests (`schema.tables`) into `@senly/schema`
 * plugins so `buildSchema({ tables, plugins })` compiles them into the same IR
 * as core tables.
 *
 * The compiler plugin name is the camelized namespace because compiler plugin
 * names must be portable identifiers, while runtime ids may contain hyphens or
 * scopes ("better-auth", "@senly/xero").
 */
import type { SchemaPlugin, TableBuilder, TableIR } from "@senly/schema/engine";

import { pluginIdToNamespace } from "./collect";
import type { SenlyAnyPlugin } from "./types";

export const pluginSchemasToSchemaPlugins = (
	plugins: readonly SenlyAnyPlugin[],
): SchemaPlugin[] =>
	plugins.flatMap((plugin) =>
		plugin.schema !== undefined &&
		Object.keys(plugin.schema.tables ?? {}).length > 0
			? [
					{
						name: pluginIdToNamespace(plugin.id),
						tables: () =>
							// Manifest tables may be TableBuilders or hand-built TableIR; the
							// compiler's input validation accepts both. The cast confines the
							// manifest's loose `Record<string, unknown>` typing to this boundary.
							(plugin.schema?.tables ?? {}) as unknown as Record<
								string,
								TableBuilder | TableIR
							>,
					},
				]
			: [],
	);
