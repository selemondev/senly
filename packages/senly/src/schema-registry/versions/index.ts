// Shipped in the package so the server, CLI and plugins resolve a version pin to the same table set.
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
