/**
 * The bridge between RUNTIME plugin manifests and the SCHEMA COMPILER.
 *
 * Runtime plugins declare tables in their manifest (`schema.tables`). Those
 * declarations were validated for name conflicts (`validate.ts`) and stored on
 * the context (`ctx.pluginSchemas`) — but nothing downstream ever consumed
 * them: the compiled schema, and therefore every generated artifact (SQL,
 * Drizzle, types, triggers), contained only core tables. A host enabling
 * `better-auth` got runtime queries against a `customer_auth_links` table
 * that no migration ever created.
 *
 * This module converts manifests into `@senly/schema` plugins so
 * `buildSchema({ tables, plugins })` compiles them into the same IR as core
 * tables — gaining compiler-grade conflict detection, deterministic ordering,
 * and plugin ownership metadata that `drizzle-ir.ts` already understands.
 *
 * The compiler-facing plugin NAME is the camelized namespace (the same key
 * hosts use for `billing.<namespace>.*`), because compiler plugin names must
 * be portable identifiers while runtime ids may contain hyphens or scopes
 * ("better-auth", "@senly/xero").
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
							// compiler's own input validation accepts both. The cast confines
							// the manifest's loose `Record<string, unknown>` typing to this
							// boundary — exactly like the adapter casts in plugin link code.
							(plugin.schema?.tables ?? {}) as unknown as Record<
								string,
								TableBuilder | TableIR
							>,
					},
				]
			: [],
	);
