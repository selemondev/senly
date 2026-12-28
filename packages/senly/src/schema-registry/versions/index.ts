import type { TableVersionLayer } from "../versioning.js";
import {
	compileSchemaAtVersion,
	resolveTablesAtVersion,
} from "../versioning.js";
import manifest_2026_08_27 from "./2026-08-27/manifest";
import { tables_2026_08_27 } from "./2026-08-27/tables";
import manifest_2026_11_26 from "./2026-11-26/manifest";
import { tables_2026_11_26 } from "./2026-11-26/tables";
import manifest_2026_12_27 from "./2026-12-27/manifest";
import { tables_2026_12_27 } from "./2026-12-27/tables";

export const TABLE_VERSION_LAYERS: readonly TableVersionLayer[] = [
	{
		manifest: manifest_2026_08_27,
		tables: tables_2026_08_27,
	},
	{
		manifest: manifest_2026_11_26,
		tables: tables_2026_11_26,
	},
	{
		manifest: manifest_2026_12_27,
		tables: tables_2026_12_27,
	},
];

export const resolveSenlyTablesAtVersion = (version: string) =>
	resolveTablesAtVersion(TABLE_VERSION_LAYERS, version);

export const compileSenlySchemaAtVersion = (version: string) =>
	compileSchemaAtVersion(TABLE_VERSION_LAYERS, version);
