import {
	compileSenlySchemaAtVersion,
	resolveSenlyTablesAtVersion,
} from "@/core/schema-registry";

export const SENLY_TABLES_VERSION = "2026-11-26";

/** The id of the last `senly migrate` step this build needs, or `null` when it needs none; Senly refuses to start on a database at a version it does not serve. */
export const SENLY_SCHEMA_VERSION: string | null =
	"2026-11-30-03-checkout-session-payment-link-index";

export const SENLY_RETIRED_SCHEMA_VERSIONS: readonly string[] = [
	"2026-11-20-01-payment-attempts-backfill",
];

const resolvedTables = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION);

export const senlyTables = resolvedTables.tables;

export const senlySchema = compileSenlySchemaAtVersion(SENLY_TABLES_VERSION);
