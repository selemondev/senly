import type {
	SchemaIR,
	SchemaIssue,
	TableBuilder,
	TableIR,
} from "@senly/schema/engine";
import { buildSchema, sameTable, throwOnErrors } from "@senly/schema/engine";

// A version is a layer, not a snapshot: layers dated <= the pin fold in ascending order and the
// newest definition per table wins.

export interface TableVersionRename {
	readonly from: string;
	readonly to: string;
}

export interface TableVersionManifest {
	/** Zero-padded ISO date, e.g. "2026-08-27". */
	readonly version: string;
	readonly changed?: readonly string[];
	readonly added?: readonly string[];
	/** No file: a tombstone. */
	readonly removed?: readonly string[];
	/** No file: resolution renames in place. */
	readonly renamed?: readonly TableVersionRename[];
}

export interface TableVersionLayer {
	readonly manifest: TableVersionManifest;
	/** Keyed by schema key; must hold exactly the tables in `manifest.changed` and `manifest.added`. */
	readonly tables: Record<string, TableBuilder | TableIR>;
}

export interface ResolvedTablesAtVersion {
	readonly version: string;
	/** The same shape `defineSchema({ tables })` accepts. */
	readonly tables: Record<string, TableBuilder | TableIR>;
	readonly sourceVersionByTableName: Record<string, string>;
}

export const defineTableVersionManifest = <
	const TManifest extends TableVersionManifest,
>(
	manifest: TManifest,
): TManifest => manifest;

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const isValidVersionDate = (version: string): boolean => {
	const match = ISO_DATE_PATTERN.exec(version);
	if (!match) return false;
	const date = new Date(`${version}T00:00:00Z`);
	return (
		!Number.isNaN(date.getTime()) &&
		date.getUTCFullYear() === Number(match[1]) &&
		date.getUTCMonth() + 1 === Number(match[2]) &&
		date.getUTCDate() === Number(match[3])
	);
};

const toTableIR = (table: TableBuilder | TableIR): TableIR =>
	"$ir" in table ? table.$ir() : table;

const renameTableIR = (table: TableIR, newName: string): TableIR => {
	const previousName = table.name;
	const renameColumnRef = <TRef extends { table?: string | undefined }>(
		ref: TRef,
	): TRef => (ref.table === previousName ? { ...ref, table: newName } : ref);

	return {
		...table,
		name: newName,
		indexes: table.indexes.map((item) => ({
			...item,
			columns: item.columns.map(renameColumnRef),
		})),
		uniques: table.uniques.map((item) => ({
			...item,
			columns: item.columns.map(renameColumnRef),
		})),
		foreignKeys: table.foreignKeys.map((item) => ({
			...item,
			columns: item.columns.map(renameColumnRef),
		})),
		checks: table.checks.map((item) => ({ ...item })),
	};
};

interface ResolvedTableEntry {
	schemaKey: string;
	definition: TableBuilder | TableIR;
	sourceVersion: string;
}

const manifestNames = (manifest: TableVersionManifest) => ({
	changed: manifest.changed ?? [],
	added: manifest.added ?? [],
	removed: manifest.removed ?? [],
	renamed: manifest.renamed ?? [],
});

const sortedLayers = (
	layers: readonly TableVersionLayer[],
	issues: SchemaIssue[],
): TableVersionLayer[] => {
	const seenVersions = new Set<string>();
	for (const layer of layers) {
		const { version } = layer.manifest;
		if (!isValidVersionDate(version)) {
			issues.push({
				level: "error",
				code: "invalid_version_date",
				message: `Schema version "${version}" must be a valid zero-padded ISO date (YYYY-MM-DD).`,
			});
		}
		if (seenVersions.has(version)) {
			issues.push({
				level: "error",
				code: "duplicate_version_date",
				message: `Schema version "${version}" is declared more than once. The date is the primary key — one release per date.`,
			});
		}
		seenVersions.add(version);
	}
	return [...layers].sort((left, right) =>
		left.manifest.version.localeCompare(right.manifest.version),
	);
};

const validateLayerTables = (
	layer: TableVersionLayer,
	tablesByName: Map<string, ResolvedTableEntry>,
	issues: SchemaIssue[],
): Map<string, { schemaKey: string; definition: TableBuilder | TableIR }> => {
	const { version } = layer.manifest;
	const { changed, added, removed, renamed } = manifestNames(layer.manifest);
	const declaredNames = new Set([...changed, ...added]);

	const layerTablesByName = new Map<
		string,
		{ schemaKey: string; definition: TableBuilder | TableIR }
	>();
	for (const [schemaKey, definition] of Object.entries(layer.tables)) {
		const tableName = toTableIR(definition).name;
		if (layerTablesByName.has(tableName)) {
			issues.push({
				level: "error",
				code: "duplicate_table_in_version",
				message: `Version "${version}" defines table "${tableName}" more than once.`,
				table: tableName,
			});
			continue;
		}
		layerTablesByName.set(tableName, { schemaKey, definition });
		if (!declaredNames.has(tableName)) {
			issues.push({
				level: "error",
				code: "version_table_not_declared",
				message: `Version "${version}" contains table "${tableName}" but its manifest does not declare it under changed/added.`,
				table: tableName,
			});
		}
	}

	for (const tableName of declaredNames) {
		if (!layerTablesByName.has(tableName)) {
			issues.push({
				level: "error",
				code: "version_declared_table_missing",
				message: `Version "${version}" declares table "${tableName}" but provides no definition for it.`,
				table: tableName,
			});
		}
	}

	for (const tableName of changed) {
		if (added.includes(tableName)) {
			issues.push({
				level: "error",
				code: "version_table_both_changed_and_added",
				message: `Version "${version}" declares table "${tableName}" as both changed and added.`,
				table: tableName,
			});
		}
		if (!tablesByName.has(tableName)) {
			issues.push({
				level: "error",
				code: "version_changed_table_unknown",
				message: `Version "${version}" changes table "${tableName}", which does not exist in any earlier version.`,
				table: tableName,
			});
		}
	}

	for (const tableName of added) {
		if (tablesByName.has(tableName)) {
			issues.push({
				level: "error",
				code: "version_added_table_already_exists",
				message: `Version "${version}" adds table "${tableName}", which already exists in an earlier version. Declare it under changed instead.`,
				table: tableName,
			});
		}
	}

	for (const tableName of removed) {
		if (!tablesByName.has(tableName)) {
			issues.push({
				level: "error",
				code: "version_removed_table_unknown",
				message: `Version "${version}" removes table "${tableName}", which does not exist in any earlier version.`,
				table: tableName,
			});
		}
		if (declaredNames.has(tableName)) {
			issues.push({
				level: "error",
				code: "version_removed_table_has_definition",
				message: `Version "${version}" removes table "${tableName}" but also declares a definition for it.`,
				table: tableName,
			});
		}
	}

	for (const rename of renamed) {
		if (!tablesByName.has(rename.from)) {
			issues.push({
				level: "error",
				code: "version_renamed_source_unknown",
				message: `Version "${version}" renames table "${rename.from}", which does not exist in any earlier version.`,
				table: rename.from,
			});
		}
		if (tablesByName.has(rename.to) || declaredNames.has(rename.to)) {
			issues.push({
				level: "error",
				code: "version_renamed_target_exists",
				message: `Version "${version}" renames "${rename.from}" to "${rename.to}", but "${rename.to}" already exists.`,
				table: rename.to,
			});
		}
	}

	return layerTablesByName;
};

const toSchemaTableMap = (
	tablesByName: Map<string, ResolvedTableEntry>,
): Record<string, TableBuilder | TableIR> =>
	Object.fromEntries(
		[...tablesByName.values()].map((entry) => [
			entry.schemaKey,
			entry.definition,
		]),
	);

const compiledTableByName = (schema: SchemaIR): Map<string, TableIR> =>
	new Map(schema.tables.map((table) => [table.name, table]));

const applyLayer = (
	layer: TableVersionLayer,
	tablesByName: Map<string, ResolvedTableEntry>,
	issues: SchemaIssue[],
): void => {
	const { version } = layer.manifest;
	const { changed, added, removed, renamed } = manifestNames(layer.manifest);
	const layerTablesByName = validateLayerTables(layer, tablesByName, issues);

	// Order matters: removed, then renamed, then changed and added.
	for (const tableName of removed) {
		tablesByName.delete(tableName);
	}

	for (const rename of renamed) {
		const entry = tablesByName.get(rename.from);
		if (!entry) continue;
		tablesByName.delete(rename.from);
		tablesByName.set(rename.to, {
			schemaKey: entry.schemaKey,
			definition: renameTableIR(toTableIR(entry.definition), rename.to),
			sourceVersion: version,
		});
	}

	for (const tableName of [...changed, ...added]) {
		const layerEntry = layerTablesByName.get(tableName);
		if (!layerEntry) continue;
		tablesByName.set(tableName, {
			schemaKey: layerEntry.schemaKey,
			definition: layerEntry.definition,
			sourceVersion: version,
		});
	}
};

// Compares compiled IR because a change that only retargets a foreign key is invisible before compilation.
const detectNoOpChanges = (
	layer: TableVersionLayer,
	parentSchemaTables: Map<string, TableIR>,
	currentSchema: SchemaIR,
	issues: SchemaIssue[],
): void => {
	const { version } = layer.manifest;
	const currentTables = compiledTableByName(currentSchema);
	for (const tableName of layer.manifest.changed ?? []) {
		const parentTable = parentSchemaTables.get(tableName);
		const currentTable = currentTables.get(tableName);
		if (!parentTable || !currentTable) continue;
		if (sameTable(parentTable, currentTable)) {
			issues.push({
				level: "error",
				code: "version_noop_table_change",
				message: `Version "${version}" declares table "${tableName}" as changed, but its definition is identical to the previous version. A no-op override would freeze the table against future versions.`,
				table: tableName,
			});
		}
	}
};

const resolveLayersUpTo = (
	layers: readonly TableVersionLayer[],
	version: string,
): {
	tablesByName: Map<string, ResolvedTableEntry>;
	issues: SchemaIssue[];
} => {
	const issues: SchemaIssue[] = [];

	if (!isValidVersionDate(version)) {
		issues.push({
			level: "error",
			code: "invalid_version_date",
			message: `Requested schema version "${version}" must be a valid zero-padded ISO date (YYYY-MM-DD).`,
		});
		throwOnErrors(issues);
	}

	if (layers.length === 0) {
		issues.push({
			level: "error",
			code: "unknown_schema_version",
			message: "No schema version layers are registered.",
		});
		throwOnErrors(issues);
	}

	const ordered = sortedLayers(layers, issues);
	throwOnErrors(issues);

	const baseVersion = ordered[0]!.manifest.version;
	const newestVersion = ordered[ordered.length - 1]!.manifest.version;
	if (version < baseVersion) {
		issues.push({
			level: "error",
			code: "unknown_schema_version",
			message: `Requested schema version "${version}" predates the earliest release "${baseVersion}".`,
		});
	}
	if (version > newestVersion) {
		issues.push({
			level: "error",
			code: "unknown_schema_version",
			message: `Requested schema version "${version}" is newer than the newest release "${newestVersion}". Versions never resolve forward.`,
		});
	}
	throwOnErrors(issues);

	const tablesByName = new Map<string, ResolvedTableEntry>();
	let parentSchemaTables = new Map<string, TableIR>();

	for (const layer of ordered) {
		if (layer.manifest.version > version) break;

		applyLayer(layer, tablesByName, issues);
		throwOnErrors(issues);

		// Each release must compile whole, which forces a column-type change to ship its dependents too.
		const compiled = buildSchema({
			schemaVersion: layer.manifest.version,
			tables: toSchemaTableMap(tablesByName),
		});
		detectNoOpChanges(layer, parentSchemaTables, compiled, issues);
		throwOnErrors(issues);
		parentSchemaTables = compiledTableByName(compiled);
	}

	return { tablesByName, issues };
};

export const resolveTablesAtVersion = (
	layers: readonly TableVersionLayer[],
	version: string,
): ResolvedTablesAtVersion => {
	const { tablesByName } = resolveLayersUpTo(layers, version);
	return {
		version,
		tables: toSchemaTableMap(tablesByName),
		sourceVersionByTableName: Object.fromEntries(
			[...tablesByName.entries()].map(([tableName, entry]) => [
				tableName,
				entry.sourceVersion,
			]),
		),
	};
};

export const compileSchemaAtVersion = (
	layers: readonly TableVersionLayer[],
	version: string,
): SchemaIR => {
	const resolved = resolveTablesAtVersion(layers, version);
	return buildSchema({ schemaVersion: version, tables: resolved.tables });
};
