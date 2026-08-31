/**
 * The runtime schema surface is resolved by the internal schema registry
 * (`@/schema/registry`). The per-table files
 * under `src/schema/registry/versions/<date>/tables/` are the source of truth;
 * this module pins the release the server runs against. `createSenly` exposes
 * the same compiled schema as `instance.$schema`, while `senlyTables` retains
 * the resolved author definitions for callers that need the raw table map.
 */
import {
	compileSenlySchemaAtVersion,
	resolveSenlyTablesAtVersion,
} from "@/core/schema-registry";

export const SENLY_SCHEMA_VERSION = "2026-08-27";

const resolvedTables = resolveSenlyTablesAtVersion(SENLY_SCHEMA_VERSION);

export const senlyTables = resolvedTables.tables;

export const senlySchema = compileSenlySchemaAtVersion(SENLY_SCHEMA_VERSION);
