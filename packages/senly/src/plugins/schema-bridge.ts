// Compiler plugin names must be portable identifiers, so runtime ids like "@senly/xero" are camelized.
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
							// Manifests may hold TableBuilders or hand-built TableIR; the compiler accepts both.
							(plugin.schema?.tables ?? {}) as unknown as Record<
								string,
								TableBuilder | TableIR
							>,
					},
				]
			: [],
	);
