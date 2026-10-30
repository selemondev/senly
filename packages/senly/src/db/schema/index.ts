import {
	compileSenlySchemaAtVersion,
	resolveSenlyTablesAtVersion,
} from "@/core/schema-registry";

export const SENLY_SCHEMA_VERSION = "2026-08-27";

const resolvedTables = resolveSenlyTablesAtVersion(SENLY_SCHEMA_VERSION);

export const senlyTables = resolvedTables.tables;

export const senlySchema = compileSenlySchemaAtVersion(SENLY_SCHEMA_VERSION);
