import { toColumnIR } from "../builder/column.js";
import { defineTable, makeTableRef } from "../builder/table.js";
import {
	immutableSnapshot,
	isImmutableSnapshot,
} from "../internal/snapshot.js";
import { throwOnErrors } from "./errors/schema-error.js";
import type {
	AnyColumnRef,
	ColumnIR,
	ComposePlugins,
	LooseSchemaTables,
	PluginSchemaBuilder,
	RuntimeSchemaReference,
	SchemaInput,
	SchemaIR,
	SchemaIssue,
	SchemaOwner,
	SchemaPlugin,
	TableBuilder,
	TableExtension,
	TableExtraIR,
	TableIR,
} from "./ir.js";
import { sameColumn, sameTable } from "./validators/equivalence.js";
import {
	isDangerousObjectKey,
	validateIdentifier,
} from "./validators/identifiers.js";
import {
	filterVersionedRefusals,
	MINIMUM_SCHEMA_VERSION,
} from "./validators/refusals.js";
import {
	compatibleForeignKeyColumns,
	validateTables,
} from "./validators/schema.js";

/**
 * Only compiler outputs enter this set. Frozen hand-built IR must still pass
 * full validation before a generator can consume it.
 */
const trustedCompiledSchemas = new WeakSet<object>();

export interface BuildSchemaInput<
	TTables extends Record<string, TableBuilder | TableIR> = Record<
		string,
		TableBuilder | TableIR
	>,
	TPlugins extends readonly SchemaPlugin[] = readonly SchemaPlugin[],
> {
	tables?: TTables;
	plugins?: TPlugins;
	/**
	 * The supported schema version this compile targets (ISO date), if it is a
	 * pinned release rather than authoring. Pins before the package baseline are
	 * invalid. A versioned refusal applies only when its `since`
	 * is at or before this, so a future refusal does not retroactively invalidate
	 * an earlier supported pin. Absent ⇒ authoring: every refusal applies.
	 */
	schemaVersion?: string;
}

const isSchemaIR = (schema: SchemaInput | unknown): schema is SchemaIR =>
	typeof schema === "object" &&
	schema !== null &&
	"kind" in schema &&
	schema.kind === "schema";

// STRUCTURAL: re-checks an object that only claims to be canonical `SchemaIR`;
// naming the parameter `SchemaIR` would assert the thing this verifies.
const canonicalSchemaIssues = (schema: unknown): SchemaIssue[] => {
	if (!isSchemaIR(schema)) return [];
	if (!Array.isArray(schema.tables) || !Array.isArray(schema.issues)) {
		return [
			{
				level: "error",
				code: "invalid_schema_input",
				message: "Canonical SchemaIR requires tables and issues arrays.",
			},
		];
	}
	if (schema.tables.some((table) => toTableIR(table) === undefined)) {
		return [
			{
				level: "error",
				code: "invalid_schema_input",
				message: "Canonical SchemaIR contains a malformed table.",
			},
		];
	}
	if (
		schema.issues.some(
			(issue) =>
				!isPlainRecord(issue) ||
				(issue.level !== "error" && issue.level !== "warning") ||
				typeof issue.code !== "string" ||
				typeof issue.message !== "string",
		)
	) {
		return [
			{
				level: "error",
				code: "invalid_schema_input",
				message: "Canonical SchemaIR contains a malformed issue.",
			},
		];
	}
	return [];
};
const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
};
// STRUCTURAL: decodes one element of that claimed schema into `TableIR`, so its
// input is a table-shaped candidate and not yet a table.
const toTableIR = (value: unknown): TableIR | undefined => {
	if (typeof value !== "object" || value === null) return undefined;
	const table =
		"$ir" in value && typeof value.$ir === "function" ? value.$ir() : value;
	if (
		!isPlainRecord(table) ||
		table.kind !== "table" ||
		typeof table.name !== "string" ||
		!isPlainRecord(table.columns) ||
		!Array.isArray(table.indexes) ||
		!Array.isArray(table.uniques) ||
		!Array.isArray(table.foreignKeys) ||
		!Array.isArray(table.checks)
	) {
		return undefined;
	}
	return table as unknown as TableIR;
};

const invalidCallbackResult = (
	issues: SchemaIssue[],
	plugin: string,
	callback: string,
): void => {
	issues.push({
		level: "error",
		code: "invalid_callback_result",
		message: `Plugin "${plugin}" ${callback} callback must return a plain object synchronously.`,
		plugin,
	});
};
// STRUCTURAL: the version arrives off the same object that only claims to be
// canonical `SchemaIR`, so `string | undefined` is a claim until this checks it.
const validateSchemaVersion = (
	version: unknown,
	issues: SchemaIssue[],
): void => {
	if (version === undefined) return;
	if (typeof version !== "string") {
		issues.push({
			level: "error",
			code: "invalid_schema_version",
			message: "Schema version must use the YYYY-MM-DD string form.",
		});
		return;
	}
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(version);
	const date = match ? new Date(`${version}T00:00:00Z`) : undefined;
	const valid =
		match !== null &&
		date !== undefined &&
		date.getUTCFullYear() === Number(match[1]) &&
		date.getUTCMonth() + 1 === Number(match[2]) &&
		date.getUTCDate() === Number(match[3]);
	if (!valid) {
		issues.push({
			level: "error",
			code: "invalid_schema_version",
			message: `schemaVersion "${version}" is not an ISO date (YYYY-MM-DD). The versioned-refusal filter compares pins lexicographically, so a non-ISO pin silently disables refusals.`,
		});
		return;
	}
	if (version < MINIMUM_SCHEMA_VERSION) {
		issues.push({
			level: "error",
			code: "invalid_schema_version",
			message: `schemaVersion "${version}" predates the minimum supported version "${MINIMUM_SCHEMA_VERSION}".`,
		});
	}
};

export const toSchemaIR = (schema: SchemaInput): SchemaIR => {
	if (!isSchemaIR(schema)) return buildSchema({ tables: schema });
	if (trustedCompiledSchemas.has(schema)) return schema;

	throwOnErrors(canonicalSchemaIssues(schema));
	const issues = [...schema.issues];
	validateTables(schema.tables, issues);
	validateSchemaVersion(schema.schemaVersion, issues);
	const gated = filterVersionedRefusals(issues, schema.schemaVersion);
	throwOnErrors(gated);
	if (
		isImmutableSnapshot(schema) &&
		gated.length === schema.issues.length &&
		gated.every((issue, index) => issue === schema.issues[index])
	) {
		return schema;
	}
	return immutableSnapshot({ ...schema, issues: gated });
};

export const defineSchema = <
	TTables extends Record<string, TableBuilder | TableIR> = Record<
		string,
		TableBuilder | TableIR
	>,
	const TPlugins extends readonly SchemaPlugin[] = readonly SchemaPlugin[],
>(
	input: BuildSchemaInput<TTables, TPlugins>,
): SchemaIR<ComposePlugins<TTables, TPlugins>> => buildSchema(input);

const cloneTable = (table: TableIR): TableIR => ({
	...table,
	owner: cloneOwner(table.owner),
	columns: Object.fromEntries(
		Object.entries(table.columns).map(([key, column]) => [key, { ...column }]),
	) as Record<string, ColumnIR>,
	indexes: table.indexes.map((index) => ({
		...index,
		columns: index.columns.map((column) => ({ ...column })),
	})),
	uniques: table.uniques.map((unique) => ({
		...unique,
		columns: unique.columns.map((column) => ({ ...column })),
	})),
	foreignKeys: table.foreignKeys.map((foreignKey) => ({
		...foreignKey,
		columns: foreignKey.columns.map((column) => ({ ...column })),
		references: {
			...foreignKey.references,
			columns: [...foreignKey.references.columns],
		},
	})),
	checks: table.checks.map((check) => ({ ...check })),
	ownership: table.ownership
		? {
				columns: { ...table.ownership.columns },
				indexes: { ...table.ownership.indexes },
				uniques: { ...table.ownership.uniques },
				foreignKeys: { ...table.ownership.foreignKeys },
				checks: { ...table.ownership.checks },
			}
		: undefined,
});

const withExtraPropertyName = (
	propertyName: string,
	extra: TableExtraIR,
): TableExtraIR => {
	return { ...extra, propertyName: extra.propertyName ?? propertyName };
};

const cloneOwner = (owner: SchemaOwner | undefined): SchemaOwner | undefined =>
	owner ? { ...owner } : undefined;

const cloneRequiredOwner = (owner: SchemaOwner): SchemaOwner => ({ ...owner });

const appOwner = (): SchemaOwner => ({ kind: "app" });
const pluginOwner = (name: string): SchemaOwner => ({ kind: "plugin", name });
const orphanedPluginOwner = (name: string): SchemaOwner => ({
	kind: "orphaned_plugin",
	name,
});

export const ownerLabel = (owner: SchemaOwner | undefined): string => {
	if (!owner || owner.kind === "app") return "app";
	if (owner.kind === "external") return `external:${owner.name}`;
	if (owner.kind === "orphaned_plugin") return `orphaned_plugin:${owner.name}`;
	return `plugin:${owner.name}`;
};

const sameOwner = (
	left: SchemaOwner | undefined,
	right: SchemaOwner | undefined,
): boolean => ownerLabel(left) === ownerLabel(right);

const attachOwnership = (table: TableIR, owner: SchemaOwner): TableIR => ({
	...table,
	owner,
	ownership: {
		columns: Object.fromEntries(
			Object.keys(table.columns).map((key) => [key, cloneRequiredOwner(owner)]),
		),
		indexes: Object.fromEntries(
			table.indexes.map((item) => [item.name, cloneRequiredOwner(owner)]),
		),
		uniques: Object.fromEntries(
			table.uniques.map((item) => [item.name, cloneRequiredOwner(owner)]),
		),
		foreignKeys: Object.fromEntries(
			table.foreignKeys.map((item) => [item.name, cloneRequiredOwner(owner)]),
		),
		checks: Object.fromEntries(
			table.checks.map((item) => [item.name, cloneRequiredOwner(owner)]),
		),
	},
});

const appendTable = (
	registry: Map<string, TableIR>,
	table: TableIR,
	owner: SchemaOwner,
	schemaKey: string | undefined,
	issues: SchemaIssue[],
): void => {
	const existing = registry.get(table.name);
	const next = attachOwnership(
		{ ...cloneTable(table), schemaKey: schemaKey ?? table.schemaKey },
		owner,
	);
	if (!existing) {
		registry.set(table.name, next);
		return;
	}
	if (sameTable(existing, next)) {
		return;
	}
	issues.push({
		level: "error",
		code: "conflicting_table_definition",
		message: `Table "${table.name}" is defined with incompatible shapes by "${ownerLabel(existing.owner)}" and "${ownerLabel(owner)}".`,
		table: table.name,
		plugin: owner.kind === "plugin" ? owner.name : undefined,
	});
};

const applyExtension = (
	registry: Map<string, TableIR>,
	tableName: string,
	extension: TableExtension,
	pluginName: string,
	issues: SchemaIssue[],
): void => {
	const table = registry.get(tableName);
	if (!table) {
		issues.push({
			level: "error",
			code: "plugin_extends_unknown_table",
			message: `Plugin "${pluginName}" extends unknown table "${tableName}".`,
			table: tableName,
			plugin: pluginName,
		});
		return;
	}

	for (const [propertyName, input] of Object.entries(extension.columns ?? {})) {
		if (isDangerousObjectKey(propertyName)) {
			issues.push({
				level: "error",
				code: "unsafe_column_property",
				message: `Unsafe column property "${propertyName}" is not allowed.`,
				table: tableName,
				column: propertyName,
				plugin: pluginName,
			});
			continue;
		}
		const column = toColumnIR(input);
		if (
			!isPlainRecord(column) ||
			column.kind !== "column" ||
			typeof column.name !== "string" ||
			typeof column.type !== "string"
		) {
			invalidCallbackResult(
				issues,
				pluginName,
				`extend["${tableName}"].columns["${propertyName}"]`,
			);
			continue;
		}
		const existing = table.columns[propertyName];
		if (!existing) {
			table.columns[propertyName] = column;
			table.ownership ??= {
				columns: {},
				indexes: {},
				uniques: {},
				foreignKeys: {},
				checks: {},
			};
			table.ownership.columns[propertyName] = pluginOwner(pluginName);
			continue;
		}
		// Tables can merge definitions across owners, but each column has one owner.
		// Reject every column redeclaration; its shape selects only the diagnostic.
		if (sameColumn(existing, column)) {
			issues.push({
				level: "error",
				code: "unsafe_column_override",
				message: `Plugin "${pluginName}" cannot override existing column "${tableName}.${propertyName}".`,
				table: tableName,
				column: propertyName,
				plugin: pluginName,
			});
			continue;
		}
		issues.push({
			level: "error",
			code: "conflicting_column_definition",
			message: `Plugin "${pluginName}" cannot redefine "${tableName}.${propertyName}" with a different shape.`,
			table: tableName,
			column: propertyName,
			plugin: pluginName,
		});
	}

	const tableRef = makeTableRef(table.columns, table.name);
	const rawExtras = extension.extras?.(tableRef);
	if (
		rawExtras !== undefined &&
		!Array.isArray(rawExtras) &&
		!isPlainRecord(rawExtras)
	) {
		invalidCallbackResult(issues, pluginName, `extend("${tableName}").extras`);
		return;
	}
	// STRUCTURAL: `extras` is whatever a plugin's callback returned, so this
	// cannot claim `TableExtraIR` before resolving and checking it.
	const resolveExtra = (extra: unknown): TableExtraIR | undefined => {
		if (typeof extra !== "object" || extra === null) return undefined;
		const resolved =
			"$irForTable" in extra && typeof extra.$irForTable === "function"
				? extra.$irForTable(tableRef)
				: "$ir" in extra && typeof extra.$ir === "function"
					? extra.$ir()
					: extra;
		if (
			!isPlainRecord(resolved) ||
			!["index", "unique", "foreign_key", "check", "mutation_guard"].includes(
				String(resolved.kind),
			)
		) {
			return undefined;
		}
		return resolved as unknown as TableExtraIR;
	};
	const extras: TableExtraIR[] = [];
	for (const [propertyName, extra] of Array.isArray(rawExtras)
		? rawExtras.map((extra) => [undefined, extra] as const)
		: Object.entries(rawExtras ?? {})) {
		const resolved = resolveExtra(extra);
		if (!resolved) {
			invalidCallbackResult(
				issues,
				pluginName,
				`extend["${tableName}"].extras`,
			);
			continue;
		}
		extras.push(
			propertyName === undefined
				? resolved
				: withExtraPropertyName(propertyName, resolved),
		);
	}

	table.ownership ??= {
		columns: {},
		indexes: {},
		uniques: {},
		foreignKeys: {},
		checks: {},
	};

	const appendExtra = <TExtra extends { name: string }>(
		bucket: TExtra[],
		owners: Record<string, SchemaOwner>,
		extra: TExtra,
		kind: "index" | "unique constraint" | "foreign key" | "check",
	): void => {
		const previousOwner = owners[extra.name];
		if (previousOwner && !sameOwner(previousOwner, pluginOwner(pluginName))) {
			issues.push({
				level: "error",
				code: "ownership_conflict",
				message: `Plugin "${pluginName}" cannot add ${kind} "${extra.name}" because it is already owned by "${ownerLabel(previousOwner)}".`,
				table: tableName,
				plugin: pluginName,
			});
			return;
		}
		bucket.push(extra);
		owners[extra.name] = pluginOwner(pluginName);
	};

	for (const extra of extras) {
		if (extra.kind === "index")
			appendExtra(table.indexes, table.ownership.indexes, extra, "index");
		if (extra.kind === "unique")
			appendExtra(
				table.uniques,
				table.ownership.uniques,
				extra,
				"unique constraint",
			);
		if (extra.kind === "foreign_key")
			appendExtra(
				table.foreignKeys,
				table.ownership.foreignKeys,
				extra,
				"foreign key",
			);
		if (extra.kind === "check")
			appendExtra(table.checks, table.ownership.checks, extra, "check");
		if (extra.kind === "mutation_guard") {
			// Mutation guards control accepted DML. An extending plugin must not
			// change the owning table's security policy, so guards belong in
			// `plugin.tables`, not `extend`.
			issues.push({
				level: "error",
				code: "plugin_mutation_guard_unsupported",
				message: `Plugin "${pluginName}" cannot attach a mutation guard to "${tableName}" through \`extend\`. Declare \`immutable()\`/\`freezeWhen()\` on the table that owns the data.`,
				table: tableName,
				plugin: pluginName,
			});
		}
	}
};

const orderPlugins = (
	plugins: readonly SchemaPlugin[],
	issues: SchemaIssue[],
): SchemaPlugin[] => {
	const byName = new Map<string, SchemaPlugin>();
	for (const plugin of plugins) {
		if (!byName.has(plugin.name)) byName.set(plugin.name, plugin);
	}

	for (const plugin of plugins) {
		for (const dependency of plugin.dependsOn ?? []) {
			if (!byName.has(dependency)) {
				issues.push({
					level: "error",
					code: "missing_plugin_dependency",
					message: `Plugin "${plugin.name}" depends on missing plugin "${dependency}".`,
					plugin: plugin.name,
				});
			}
		}
	}

	const ordered: SchemaPlugin[] = [];
	const visiting = new Set<string>();
	const visited = new Set<string>();
	const cycleKeys = new Set<string>();

	const visit = (plugin: SchemaPlugin, stack: string[]): void => {
		if (visited.has(plugin.name)) return;
		if (visiting.has(plugin.name)) {
			const cycle = [...stack.slice(stack.indexOf(plugin.name)), plugin.name];
			const cycleKey = cycle.join(">");
			if (!cycleKeys.has(cycleKey)) {
				issues.push({
					level: "error",
					code: "cyclic_plugin_dependency",
					message: `Plugin dependency cycle detected: ${cycle.join(" -> ")}.`,
					plugin: plugin.name,
				});
				cycleKeys.add(cycleKey);
			}
			return;
		}

		visiting.add(plugin.name);
		for (const dependency of plugin.dependsOn ?? []) {
			const dependencyPlugin = byName.get(dependency);
			if (dependencyPlugin) visit(dependencyPlugin, [...stack, dependency]);
		}
		visiting.delete(plugin.name);
		visited.add(plugin.name);
		ordered.push(plugin);
	};

	for (const plugin of plugins) {
		const canonical = byName.get(plugin.name);
		if (canonical === plugin) visit(plugin, [plugin.name]);
	}

	return ordered;
};

const schemaReferenceForTables = (
	tables: TableIR[],
	issues: SchemaIssue[],
): RuntimeSchemaReference => {
	const refs: RuntimeSchemaReference = Object.create(null);
	const keys = new Map<string, string>();

	for (const table of tables) {
		const key = table.schemaKey ?? table.name;
		const existing = keys.get(key);
		if (existing && existing !== table.name) {
			issues.push({
				level: "error",
				code: "duplicate_generated_identifier",
				message: `Schema key "${key}" is used by both "${existing}" and "${table.name}".`,
				table: table.name,
			});
			continue;
		}
		keys.set(key, table.name);
		refs[key] = makeTableRef<Record<string, ColumnIR>, RuntimeSchemaReference>(
			table.columns,
			table.name,
		);
	}

	return refs;
};

const columnByPhysicalName = (
	table: TableIR,
	name: string,
): ColumnIR | undefined =>
	Object.values(table.columns).find((column) => column.name === name);

const isColumnRefArray = (
	value: AnyColumnRef | readonly AnyColumnRef[],
): value is readonly AnyColumnRef[] => Array.isArray(value);

const normalizeResolvedRefs = (
	value: AnyColumnRef | readonly AnyColumnRef[],
): AnyColumnRef[] => (isColumnRefArray(value) ? [...value] : [value]);

const resolveForeignKeys = (tables: TableIR[], issues: SchemaIssue[]): void => {
	const schemaRef = schemaReferenceForTables(tables, issues);
	const tableByName = new Map(tables.map((table) => [table.name, table]));

	for (const table of tables) {
		table.foreignKeys = table.foreignKeys.map((foreignKey) => {
			if (!foreignKey.referenceResolver) {
				if (
					!foreignKey.references.table ||
					foreignKey.references.columns.length === 0
				) {
					issues.push({
						level: "error",
						code: "unresolved_foreign_key_reference",
						message: `Foreign key "${foreignKey.name}" must use references(schema => schema.table.column).`,
						table: table.name,
					});
				}
				return foreignKey;
			}

			let resolved: AnyColumnRef[];
			try {
				const result = foreignKey.referenceResolver(schemaRef);
				if (!result) {
					issues.push({
						level: "error",
						code: "unresolved_foreign_key_reference",
						message: `Foreign key "${foreignKey.name}" references a table or column that is not in the compiled schema graph.`,
						table: table.name,
					});
					return foreignKey;
				}
				resolved = normalizeResolvedRefs(result);
			} catch (cause) {
				issues.push({
					level: "error",
					code: "unresolved_foreign_key_reference",
					message: `Foreign key "${foreignKey.name}" reference resolver threw before it returned a schema column.`,
					table: table.name,
					cause,
				});
				return foreignKey;
			}

			if (
				resolved.length === 0 ||
				resolved.some((column) => !column?.table || !column.name)
			) {
				issues.push({
					level: "error",
					code: "unresolved_foreign_key_reference",
					message: `Foreign key "${foreignKey.name}" must resolve to one or more schema columns.`,
					table: table.name,
				});
				return foreignKey;
			}

			const firstResolved = resolved[0];
			if (!firstResolved?.table) {
				issues.push({
					level: "error",
					code: "unresolved_foreign_key_reference",
					message: `Foreign key "${foreignKey.name}" must resolve to one or more schema columns.`,
					table: table.name,
				});
				return foreignKey;
			}

			const targetTableName = firstResolved.table;
			if (resolved.some((column) => column.table !== targetTableName)) {
				issues.push({
					level: "error",
					code: "invalid_foreign_key_reference",
					message: `Foreign key "${foreignKey.name}" cannot reference columns from multiple tables.`,
					table: table.name,
				});
				return foreignKey;
			}

			if (foreignKey.columns.length !== resolved.length) {
				issues.push({
					level: "error",
					code: "invalid_foreign_key_reference",
					message: `Foreign key "${foreignKey.name}" maps ${foreignKey.columns.length} local columns to ${resolved.length} referenced columns.`,
					table: table.name,
				});
			}

			const targetTable = tableByName.get(targetTableName);
			if (!targetTable) {
				issues.push({
					level: "error",
					code: "invalid_foreign_key_table",
					message: `Foreign key "${foreignKey.name}" references unknown table "${targetTableName}".`,
					table: table.name,
				});
			}

			for (
				let index = 0;
				index < Math.min(foreignKey.columns.length, resolved.length);
				index += 1
			) {
				const localRef = foreignKey.columns[index];
				const targetRef = resolved[index];
				if (!localRef || !targetRef) continue;
				const localColumn = columnByPhysicalName(table, localRef.name);
				const targetColumn = targetTable
					? columnByPhysicalName(targetTable, targetRef.name)
					: undefined;
				if (
					localColumn &&
					targetColumn &&
					!compatibleForeignKeyColumns(localColumn, targetColumn)
				) {
					issues.push({
						level: "error",
						code: "incompatible_foreign_key_column",
						message: `Foreign key "${foreignKey.name}" maps incompatible columns "${table.name}.${localColumn.name}" and "${targetTable?.name ?? targetTableName}.${targetColumn.name}".`,
						table: table.name,
						column: localColumn.name,
					});
				}
			}

			const { referenceResolver: _referenceResolver, ...next } = foreignKey;
			next.references = {
				table: targetTableName,
				columns: resolved.map((column) => column.name),
			};
			return next;
		});
	}
};

const replaceOwner = (
	owner: SchemaOwner | undefined,
	pluginName: string,
): SchemaOwner | undefined =>
	owner?.kind === "plugin" && owner.name === pluginName
		? orphanedPluginOwner(pluginName)
		: owner;

const markOwnershipRecordOrphaned = (
	owners: Record<string, SchemaOwner>,
	pluginName: string,
): Record<string, SchemaOwner> =>
	Object.fromEntries(
		Object.entries(owners).map(([key, owner]) => [
			key,
			replaceOwner(owner, pluginName) ?? owner,
		]),
	);

/**
 * Return an immutable schema copy that marks one removed plugin's artifacts as
 * orphaned. The function preserves every artifact and appends one warning so a
 * caller can reconcile ownership without an implicit destructive change.
 */
export const markPluginArtifactsOrphaned = (
	schema: SchemaIR,
	pluginName: string,
): SchemaIR =>
	immutableSnapshot({
		...schema,
		tables: schema.tables.map((table) => ({
			...cloneTable(table),
			owner: replaceOwner(table.owner, pluginName),
			ownership: table.ownership
				? {
						columns: markOwnershipRecordOrphaned(
							table.ownership.columns,
							pluginName,
						),
						indexes: markOwnershipRecordOrphaned(
							table.ownership.indexes,
							pluginName,
						),
						uniques: markOwnershipRecordOrphaned(
							table.ownership.uniques,
							pluginName,
						),
						foreignKeys: markOwnershipRecordOrphaned(
							table.ownership.foreignKeys,
							pluginName,
						),
						checks: markOwnershipRecordOrphaned(
							table.ownership.checks,
							pluginName,
						),
					}
				: undefined,
		})),
		issues: [
			...schema.issues,
			{
				level: "warning",
				code: "orphaned_plugin_artifacts",
				message: `Plugin "${pluginName}" was removed; previously owned schema artifacts are marked orphaned and must not be dropped implicitly.`,
				plugin: pluginName,
			},
		],
	});

/**
 * Compose tables and plugins into immutable schema IR. Resolves deferred
 * foreign keys, validates structure and portability, and throws `SchemaError`
 * when any error-level issue remains.
 */
export const buildSchema = <
	TTables extends Record<string, TableBuilder | TableIR> = Record<
		string,
		TableBuilder | TableIR
	>,
	TPlugins extends readonly SchemaPlugin[] = readonly SchemaPlugin[],
>(
	input: BuildSchemaInput<TTables, TPlugins>,
): SchemaIR<ComposePlugins<TTables, TPlugins>> => {
	const issues: SchemaIssue[] = [];
	const record = isPlainRecord(input) ? input : {};
	if (!isPlainRecord(input)) {
		issues.push({
			level: "error",
			code: "invalid_schema_input",
			message: "Schema input must be a plain object.",
		});
	}
	const tables = isPlainRecord(record.tables) ? record.tables : {};
	if (record.tables !== undefined && !isPlainRecord(record.tables)) {
		issues.push({
			level: "error",
			code: "invalid_schema_input",
			message: "Schema tables must be a plain object.",
		});
	}
	const rawPlugins = Array.isArray(record.plugins) ? record.plugins : [];
	if (record.plugins !== undefined && !Array.isArray(record.plugins)) {
		issues.push({
			level: "error",
			code: "invalid_schema_input",
			message: "Schema plugins must be an array.",
		});
	}
	const schemaVersion =
		typeof record.schemaVersion === "string" ? record.schemaVersion : undefined;
	if (
		record.schemaVersion !== undefined &&
		typeof record.schemaVersion !== "string"
	) {
		issues.push({
			level: "error",
			code: "invalid_schema_version",
			message: "Schema version must use the YYYY-MM-DD string form.",
		});
	}
	const plugins: SchemaPlugin[] = [];
	for (const rawPlugin of rawPlugins) {
		if (
			!isPlainRecord(rawPlugin) ||
			typeof rawPlugin.name !== "string" ||
			(rawPlugin.dependsOn !== undefined &&
				(!Array.isArray(rawPlugin.dependsOn) ||
					!rawPlugin.dependsOn.every(
						(dependency) => typeof dependency === "string",
					))) ||
			(rawPlugin.tables !== undefined &&
				typeof rawPlugin.tables !== "function") ||
			(rawPlugin.extend !== undefined && typeof rawPlugin.extend !== "function")
		) {
			issues.push({
				level: "error",
				code: "invalid_plugin_definition",
				message:
					"Each plugin must be a plain object with a name, string dependencies, and synchronous callback functions.",
			});
			continue;
		}
		plugins.push(rawPlugin as unknown as SchemaPlugin);
	}
	const registry = new Map<string, TableIR>();
	const pluginNames = new Set<string>();

	for (const plugin of plugins) {
		validateIdentifier(
			issues,
			plugin.name,
			"invalid_plugin_name",
			`Invalid plugin name "${plugin.name}".`,
			{
				plugin: plugin.name,
			},
		);
		if (pluginNames.has(plugin.name)) {
			issues.push({
				level: "error",
				code: "duplicate_plugin_name",
				message: `Duplicate plugin "${plugin.name}".`,
				plugin: plugin.name,
			});
		}
		pluginNames.add(plugin.name);
	}

	for (const [key, tableInput] of Object.entries(tables)) {
		if (isDangerousObjectKey(key)) {
			issues.push({
				level: "error",
				code: "unsafe_table_property",
				message: `Unsafe table property "${key}" is not allowed.`,
			});
			continue;
		}
		const table = toTableIR(tableInput);
		if (!table) {
			issues.push({
				level: "error",
				code: "invalid_table_input",
				message: `Schema table property "${key}" must contain a TableBuilder or complete TableIR.`,
			});
			continue;
		}
		appendTable(registry, table, appOwner(), key, issues);
	}

	const table: PluginSchemaBuilder<LooseSchemaTables>["table"] = defineTable;
	const extendTable = ((_name, extension) =>
		extension) as PluginSchemaBuilder<LooseSchemaTables>["extendTable"];

	const schemaBuilder: PluginSchemaBuilder<LooseSchemaTables> = {
		table,
		extendTable,
	};

	const orderedPlugins = orderPlugins(plugins, issues);

	for (const plugin of orderedPlugins) {
		const pluginTables = plugin.tables?.(schemaBuilder);
		if (plugin.tables && !isPlainRecord(pluginTables)) {
			invalidCallbackResult(issues, plugin.name, "tables");
			continue;
		}
		for (const [key, tableInput] of Object.entries(pluginTables ?? {})) {
			if (isDangerousObjectKey(key)) {
				issues.push({
					level: "error",
					code: "unsafe_table_property",
					message: `Unsafe plugin table property "${key}" is not allowed.`,
					plugin: plugin.name,
				});
				continue;
			}
			const table = toTableIR(tableInput);
			if (!table) {
				invalidCallbackResult(issues, plugin.name, `tables["${key}"]`);
				continue;
			}
			appendTable(registry, table, pluginOwner(plugin.name), key, issues);
		}
	}

	for (const plugin of orderedPlugins) {
		const extensions = plugin.extend?.(schemaBuilder);
		if (plugin.extend && !isPlainRecord(extensions)) {
			invalidCallbackResult(issues, plugin.name, "extend");
			continue;
		}
		for (const [tableName, extension] of Object.entries(extensions ?? {})) {
			if (
				!isPlainRecord(extension) ||
				(extension.columns !== undefined &&
					!isPlainRecord(extension.columns)) ||
				(extension.extras !== undefined &&
					typeof extension.extras !== "function")
			) {
				invalidCallbackResult(issues, plugin.name, `extend["${tableName}"]`);
				continue;
			}
			applyExtension(
				registry,
				tableName,
				extension as unknown as TableExtension,
				plugin.name,
				issues,
			);
		}
	}

	const schema: SchemaIR<ComposePlugins<TTables, TPlugins>> = {
		kind: "schema",
		tables: [...registry.values()],
		issues,
		schemaVersion,
	};
	resolveForeignKeys(schema.tables, issues);
	validateTables(schema.tables, issues);
	// The pin is compared LEXICOGRAPHICALLY against each refusal's `since`,
	// which is only sound for real ISO calendar dates.
	validateSchemaVersion(schemaVersion, issues);
	// A pinned compile drops refusals newer than the pin. Authoring keeps every
	// refusal. Baseline validation is never versioned and therefore never filtered.
	const gated = filterVersionedRefusals(issues, schemaVersion);
	schema.issues = gated;
	throwOnErrors(gated);
	const compiled = immutableSnapshot(schema);
	trustedCompiledSchemas.add(compiled);
	return compiled;
};
