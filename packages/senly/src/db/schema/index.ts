import {
	compileSenlySchemaAtVersion,
	resolveSenlyTablesAtVersion,
} from "@/core/schema-registry";

export const SENLY_TABLES_VERSION = "2026-08-27";

/** The id of the last `senly migrate` step this build needs; Senly refuses to start on a database at another version. */
export const SENLY_SCHEMA_VERSION = "2026-11-20-01-payment-attempts-backfill";

const resolvedTables = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION);

export const senlyTables = resolvedTables.tables;

export const senlySchema = compileSenlySchemaAtVersion(SENLY_TABLES_VERSION);
