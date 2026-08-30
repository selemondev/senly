/**
 * The ordered registry of Senly's table-version layers (see
 * docs/schema-versioning-examples.md). Each entry pairs a release manifest
 * with the per-table definitions that release ships. New releases append an
 * entry here; resolution handles ordering and validation.
 *
 * These layers ship inside the package so any consumer (the server, the CLI,
 * plugins) resolves a version pin to the exact same table set.
 */
import type { TableVersionLayer } from "../versioning.js";
import {
	compileSchemaAtVersion,
	resolveTablesAtVersion,
} from "../versioning.js";
import manifest_2026_08_27 from "./2026-08-27/manifest";
import { tables_2026_08_27 } from "./2026-08-27/tables";

export const TABLE_VERSION_LAYERS: readonly TableVersionLayer[] = [
	{
		manifest: manifest_2026_08_27,
		tables: tables_2026_08_27,
	},
];

export const resolveSenlyTablesAtVersion = (version: string) =>
	resolveTablesAtVersion(TABLE_VERSION_LAYERS, version);

export const compileSenlySchemaAtVersion = (version: string) =>
	compileSchemaAtVersion(TABLE_VERSION_LAYERS, version);
