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
						tables: () => {
							// SAFETY: schema-bridge plugins declare `@senly/schema` TableBuilder or TableIR table definitions.
							return (plugin.schema?.tables ?? {}) as Record<
								string,
								TableBuilder | TableIR
							>;
						},
					},
				]
			: [],
	);
