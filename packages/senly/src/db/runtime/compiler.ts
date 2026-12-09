import { DrizzleAdapterError } from "@senly/errors";
import type { Dialect } from "@senly/schema/engine";
import type { Column, Relations, SQL, Table } from "drizzle-orm";
import { getTableColumns, sql } from "drizzle-orm";
import * as mysql from "drizzle-orm/mysql-core";
import * as pg from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { realClock } from "@/core/context/clock";

import {
	DECIMAL_COLUMN_SOURCE,
	decimalDataType,
	mysqlStringDecimal,
	pgStringNumeric,
} from "./decimal";
import type {
	ColumnIR,
	ColumnType,
	JsonDefault,
	PortableDefault,
	ReferentialAction,
	SchemaIR,
	TableIR,
} from "./drizzle-ir";
import { toCamelIdentifier, uniqueIdentifier } from "./identifier";
import { validateIR } from "./ir-validation";
import { compileRelations, generateRelationsSource } from "./relations";

export { generateRelationsSource } from "./relations";

export type DrizzleProvider = "pg" | "postgres" | "postgresql" | "mysql";
export type { Dialect };

export type PortableSchemaInput = SchemaIR;

export type DrizzleCompiledSchema = Record<string, Table | Relations>;

export interface CompiledDrizzleSchema {
	provider: DrizzleProvider;
	dialect: Dialect;
	ir: SchemaIR;
	schema: DrizzleCompiledSchema;
}

export const providerToDialect = (provider: DrizzleProvider): Dialect => {
	if (provider === "mysql") return "mysql";
	if (provider === "pg" || provider === "postgres" || provider === "postgresql")
		return "postgres";
	throw new DrizzleAdapterError(
		"INVALID_PROVIDER",
		'Provider must be "pg", "postgres", "postgresql", or "mysql".',
	);
};

const requiredMapValue = <K, V>(map: ReadonlyMap<K, V>, key: K): V => {
	const value = map.get(key);
	if (value === undefined) {
		throw new Error(
			`Internal Drizzle compiler mapping is missing "${String(key)}".`,
		);
	}
	return value;
};

const tableExportNames = (ir: SchemaIR): Map<string, string> => {
	const used = new Set<string>();
	const names = new Map<string, string>();
	for (const table of Object.values(ir.tables)) {
		names.set(
			table.tableName,
			uniqueIdentifier(toCamelIdentifier(table.tableName) || "table", used),
		);
	}
	return names;
};

const columnPropertyNames = (table: TableIR): Map<string, string> => {
	const used = new Set<string>();
	const names = new Map<string, string>();
	for (const col of table.columns) {
		names.set(
			col.name,
			uniqueIdentifier(toCamelIdentifier(col.name) || "column", used),
		);
	}
	return names;
};

const enumLength = (col: ColumnIR): number =>
	Math.max(1, ...(col.enumValues ?? [""]).map((value) => value.length));

const enumCheckName = (table: TableIR, col: ColumnIR): string =>
	`${table.tableName}_${col.name}_enum_check`;

const sqlStringLiteral = (value: string): string =>
	`'${value.replaceAll("'", "''")}'`;

const enumInList = (col: ColumnIR): string =>
	(col.enumValues ?? []).map(sqlStringLiteral).join(", ");

// STRUCTURAL: Drizzle's overloaded builder unions stop being callable once `pg` and `mysql` merge, so this names only the chained methods.
type DrizzleColumnBuilder = {
	primaryKey?: () => DrizzleColumnBuilder;
	notNull?: () => DrizzleColumnBuilder;
	unique?: () => DrizzleColumnBuilder;
	default?: (value: unknown) => DrizzleColumnBuilder;
	defaultNow?: () => DrizzleColumnBuilder;
	autoincrement?: () => DrizzleColumnBuilder;
	array?: () => DrizzleColumnBuilder;
	$defaultFn?: (fn: () => unknown) => DrizzleColumnBuilder;
	$onUpdate?: (fn: () => unknown) => DrizzleColumnBuilder;
	references?: (
		ref: () => unknown,
		actions?: { onDelete?: ReferentialAction; onUpdate?: ReferentialAction },
	) => DrizzleColumnBuilder;
};

// STRUCTURAL: a default is whatever literal the schema author wrote, so its type comes from the column, not this function.
const defaultValue = (col: ColumnIR): unknown =>
	col.default !== null && col.default instanceof Object
		? col.default.value
		: col.default;

const requireNumber = (
	value: number | null,
	col: ColumnIR,
	field: string,
): number => {
	if (value === null)
		throw new DrizzleAdapterError(
			"IR_MISSING_DECIMAL_PRECISION",
			`Column "${col.name}" is missing ${field}.`,
		);
	return value;
};

type DialectIndexBuilder = pg.IndexBuilder | mysql.IndexBuilder;

interface CoreApi {
	check: (name: string, value: SQL) => object;
	index: (name: string, cols: Column[]) => DialectIndexBuilder;
	uniqueIndex: (name: string, cols: Column[]) => DialectIndexBuilder;
	unique: (name: string, cols: Column[]) => object;
}

interface ReferenceActions {
	onDelete?: ReferentialAction;
	onUpdate?: ReferentialAction;
}

const coreApi = (dialect: Dialect): CoreApi => {
	if (dialect === "postgres") {
		return {
			check: (name, value) => pg.check(name, value),
			index: (name, cols) => {
				// SAFETY: validateIR guarantees every index names at least one valid column in the table.
				const [first, ...rest] = cols as [never, ...never[]];
				return pg.index(name).on(first, ...rest);
			},
			uniqueIndex: (name, cols) => {
				// SAFETY: validateIR guarantees every unique index names at least one valid column in the table.
				const [first, ...rest] = cols as [never, ...never[]];
				return pg.uniqueIndex(name).on(first, ...rest);
			},
			unique: (name, cols) => {
				// SAFETY: validateIR guarantees every unique constraint names at least one valid column in the table.
				const [first, ...rest] = cols as [never, ...never[]];
				return pg.unique(name).on(first, ...rest);
			},
		};
	}
	return {
		check: (name, value) => mysql.check(name, value),
		index: (name, cols) => {
			// SAFETY: validateIR guarantees every index names at least one valid column in the table.
			const [first, ...rest] = cols as [never, ...never[]];
			return mysql.index(name).on(first, ...rest);
		},
		uniqueIndex: (name, cols) => {
			// SAFETY: validateIR guarantees every unique index names at least one valid column in the table.
			const [first, ...rest] = cols as [never, ...never[]];
			return mysql.uniqueIndex(name).on(first, ...rest);
		},
		unique: (name, cols) => {
			// SAFETY: validateIR guarantees every unique constraint names at least one valid column in the table.
			const [first, ...rest] = cols as [never, ...never[]];
			return mysql.unique(name).on(first, ...rest);
		},
	};
};

const runtimeColumn = (
	dialect: Dialect,
	tableName: string,
	col: ColumnIR,
): DrizzleColumnBuilder => {
	const name = col.name;
	// STRUCTURAL: each branch returns a different builder class whose union can't be written, so the result is narrowed once.
	const build = (): unknown => {
		if (dialect === "postgres") {
			switch (col.type) {
				case "uuid":
					return pg.varchar(name, { length: 36 });
				case "string":
					return pg.varchar(name, {
						length: requireNumber(col.length, col, "length"),
					});
				case "text":
					return pg.text(name);
				case "boolean":
					return pg.boolean(name);
				case "integer":
					return col.autoIncrement ? pg.serial(name) : pg.integer(name);
				// Senly treats every bigint as a JS number, so it is read in `number` mode, not as a JSON-hostile BigInt.
				case "bigint":
					return col.autoIncrement
						? pg.bigserial(name, { mode: "number" })
						: pg.bigint(name, { mode: "number" });
				case "decimal":
					return pgStringNumeric(tableName, name, {
						precision: requireNumber(col.precision, col, "precision"),
						scale: requireNumber(col.scale, col, "scale"),
					});
				case "float":
					return pg.real(name);
				case "timestamp":
					return pg.timestamp(name, {
						precision: 6,
						withTimezone: false,
						mode: "date",
					});
				case "timestamptz":
					return pg.timestamp(name, {
						precision: 6,
						withTimezone: true,
						mode: "date",
					});
				case "date":
					return pg.date(name, { mode: "string" });
				case "json":
					return pg.jsonb(name);
				case "enum":
					return pg.varchar(name, { length: enumLength(col) });
			}
		} else {
			switch (col.type) {
				case "uuid":
					return mysql.varchar(name, { length: 36 });
				case "string":
					return mysql.varchar(name, {
						length: requireNumber(col.length, col, "length"),
					});
				case "text":
					return mysql.text(name);
				case "boolean":
					return mysql.boolean(name);
				case "integer":
					return mysql.int(name);
				case "bigint":
					return mysql.bigint(name, { mode: "number" });
				case "decimal":
					return mysqlStringDecimal(tableName, name, {
						precision: requireNumber(col.precision, col, "precision"),
						scale: requireNumber(col.scale, col, "scale"),
					});
				case "float":
					return mysql.float(name);
				case "timestamp":
				case "timestamptz":
					return mysql.datetime(name, { fsp: 6, mode: "date" });
				case "date":
					return mysql.date(name, { mode: "string" });
				case "json":
					return mysql.json(name);
				case "enum":
					return mysql.varchar(name, { length: enumLength(col) });
			}
		}
	};
	if (col.array) {
		if (dialect === "mysql") {
			// SAFETY: mysql.json returns a Drizzle column builder supporting DrizzleColumnBuilder's chained methods.
			return mysql.json(name) as DrizzleColumnBuilder;
		}
		// SAFETY: build() returns a pg Drizzle column builder supporting DrizzleColumnBuilder's chained methods.
		const base = build() as DrizzleColumnBuilder;
		return base.array?.() ?? base;
	}
	// SAFETY: build() returns a Drizzle column builder supporting DrizzleColumnBuilder's chained methods.
	return build() as DrizzleColumnBuilder;
};

const compileRuntime = (
	dialect: Dialect,
	ir: SchemaIR,
): DrizzleCompiledSchema => {
	const core = coreApi(dialect);
	const exportNames = tableExportNames(ir);
	const tables: Record<string, Table> = {};
	const propsByTable = new Map<string, Map<string, string>>();
	for (const table of Object.values(ir.tables))
		propsByTable.set(table.tableName, columnPropertyNames(table));

	const columnRef = (tablePhysical: string, columnPhysical: string): Column => {
		const exportName = requiredMapValue(exportNames, tablePhysical);
		const prop =
			propsByTable.get(tablePhysical)?.get(columnPhysical) ??
			toCamelIdentifier(columnPhysical);
		const targetTable = tables[exportName];
		if (!targetTable) {
			throw new Error(`Missing compiled table "${exportName}".`);
		}
		const column = getTableColumns(targetTable)[prop];
		if (!column) {
			throw new Error(`Missing compiled column "${exportName}.${prop}".`);
		}
		return column;
	};

	for (const table of Object.values(ir.tables)) {
		const props = requiredMapValue(propsByTable, table.tableName);
		const columns: Record<string, DrizzleColumnBuilder> = {};
		for (const col of table.columns) {
			let builder = runtimeColumn(dialect, table.tableName, col);
			if (col.primaryKey) builder = builder.primaryKey?.() ?? builder;
			else if (col.notNull) builder = builder.notNull?.() ?? builder;
			if (col.autoIncrement && dialect === "mysql")
				builder = builder.autoincrement?.() ?? builder;
			if (col.generated === "uuidv7")
				builder = builder.$defaultFn?.(() => uuidv7()) ?? builder;
			if (col.onUpdateNow)
				builder = builder.$onUpdate?.(() => realClock.now()) ?? builder;
			if (col.default !== null)
				builder = builder.default?.(defaultValue(col)) ?? builder;
			if (col.defaultNow) {
				builder =
					dialect === "mysql" &&
					(col.type === "timestamp" || col.type === "timestamptz")
						? (builder
								.default?.(sql.raw("CURRENT_TIMESTAMP(6)"))
								?.$defaultFn?.(() => realClock.now()) ?? builder)
						: (builder.defaultNow?.() ?? builder);
			}
			if (col.unique) builder = builder.unique?.() ?? builder;
			if (col.references) {
				const ref = col.references;
				const actions: ReferenceActions = {};
				if (ref.onDelete) actions.onDelete = ref.onDelete;
				if (ref.onUpdate) actions.onUpdate = ref.onUpdate;
				builder =
					builder.references?.(
						() => columnRef(ref.table, ref.column),
						Object.keys(actions).length ? actions : undefined,
					) ?? builder;
			}
			columns[requiredMapValue(props, col.name)] = builder;
		}

		const extras = (self: Record<string, Column>): object[] => {
			const items: object[] = [];
			const resolveColumn = (columnName: string): Column => {
				const resolved = self[requiredMapValue(props, columnName)];
				if (!resolved) {
					throw new Error(
						`Missing compiled column "${table.tableName}.${columnName}".`,
					);
				}
				return resolved;
			};
			for (const col of table.columns) {
				if (col.type !== "enum") continue;
				items.push(
					core.check(
						enumCheckName(table, col),
						sql`${resolveColumn(col.name)} in ${sql.raw(`(${enumInList(col)})`)}`,
					),
				);
				for (const check of col.checks)
					items.push(core.check(check.name, sql.raw(check.expression)));
			}
			for (const col of table.columns) {
				if (col.type === "enum") continue;
				for (const check of col.checks)
					items.push(core.check(check.name, sql.raw(check.expression)));
			}
			for (const check of table.checks) {
				items.push(core.check(check.name, sql.raw(check.expression)));
			}
			for (const index of table.indexes) {
				const cols = index.columns.map(resolveColumn);
				let item = index.unique
					? core.uniqueIndex(index.name, cols)
					: core.index(index.name, cols);
				if (index.where && dialect === "postgres" && "where" in item) {
					item = item.where(sql.raw(index.where));
				}
				items.push(item);
			}
			for (const uc of table.uniqueConstraints) {
				const cols = uc.columns.map(resolveColumn);
				items.push(core.unique(uc.name, cols));
			}
			return items;
		};

		const exportName = requiredMapValue(exportNames, table.tableName);
		if (dialect === "postgres") {
			// SAFETY: columns and extras were constructed with pg-core builders matching pgTable's runtime contract.
			tables[exportName] = pg.pgTable(
				table.tableName,
				columns as never,
				extras as never,
			);
		} else {
			// SAFETY: columns and extras were constructed with mysql-core builders matching mysqlTable's runtime contract.
			tables[exportName] = mysql.mysqlTable(
				table.tableName,
				columns as never,
				extras as never,
			);
		}
	}

	const compiledRelations = compileRelations(
		ir,
		tables,
		exportNames,
		propsByTable,
	);
	return Object.fromEntries<Table | Relations>([
		...Object.entries(tables),
		...Object.entries(compiledRelations),
	]);
};

export const compileDrizzleSchema = (
	provider: DrizzleProvider,
	ir: SchemaIR,
): CompiledDrizzleSchema => {
	const dialect = providerToDialect(provider);
	validateIR(ir);
	return { provider, dialect, ir, schema: compileRuntime(dialect, ir) };
};

interface ColumnTypeCode {
	readonly fn: string;
	readonly code: string;
}

interface SchemaImportNames {
	readonly core: string[];
	readonly orm: string[];
	readonly uuidv7: boolean;
}

const isString = (value: PortableDefault): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const literalCode = (value: PortableDefault | JsonDefault): string => {
	if (value !== null && value instanceof Object)
		return JSON.stringify(value.value);
	return isString(value) ? JSON.stringify(value) : String(value);
};

const columnTypeCode = (
	dialect: Dialect,
	tableName: string,
	col: ColumnIR,
): ColumnTypeCode => {
	const n = JSON.stringify(col.name);
	const decimal = (): ColumnTypeCode => ({
		fn: "customType",
		code: `senlyDecimal(${JSON.stringify(tableName)}, ${n}, ${JSON.stringify(
			decimalDataType(dialect, {
				precision: requireNumber(col.precision, col, "precision"),
				scale: requireNumber(col.scale, col, "scale"),
			}),
		)})`,
	});
	if (col.array && dialect === "mysql")
		return { fn: "json", code: `json(${n})` };
	const pgMap = {
		uuid: () => ({ fn: "uuid", code: `uuid(${n})` }),
		string: () => ({
			fn: "varchar",
			code: `varchar(${n}, { length: ${col.length} })`,
		}),
		text: () => ({ fn: "text", code: `text(${n})` }),
		boolean: () => ({ fn: "boolean", code: `boolean(${n})` }),
		integer: () =>
			col.autoIncrement
				? { fn: "serial", code: `serial(${n})` }
				: { fn: "integer", code: `integer(${n})` },
		bigint: () =>
			col.autoIncrement
				? { fn: "bigserial", code: `bigserial(${n}, { mode: "number" })` }
				: { fn: "bigint", code: `bigint(${n}, { mode: "number" })` },
		decimal,
		float: () => ({ fn: "real", code: `real(${n})` }),
		timestamp: () => ({
			fn: "timestamp",
			code: `timestamp(${n}, { precision: 6, withTimezone: false, mode: "date" })`,
		}),
		timestamptz: () => ({
			fn: "timestamp",
			code: `timestamp(${n}, { precision: 6, withTimezone: true, mode: "date" })`,
		}),
		date: () => ({ fn: "date", code: `date(${n}, { mode: "string" })` }),
		json: () => ({ fn: "jsonb", code: `jsonb(${n})` }),
		enum: () => ({
			fn: "varchar",
			code: `varchar(${n}, { length: ${enumLength(col)} })`,
		}),
	} satisfies Record<ColumnType, () => ColumnTypeCode>;
	const mysqlMap = {
		uuid: () => ({ fn: "char", code: `char(${n}, { length: 36 })` }),
		string: () => ({
			fn: "varchar",
			code: `varchar(${n}, { length: ${col.length} })`,
		}),
		text: () => ({ fn: "text", code: `text(${n})` }),
		boolean: () => ({ fn: "boolean", code: `boolean(${n})` }),
		integer: () => ({ fn: "int", code: `int(${n})` }),
		bigint: () => ({ fn: "bigint", code: `bigint(${n}, { mode: "number" })` }),
		decimal,
		float: () => ({ fn: "float", code: `float(${n})` }),
		timestamp: () => ({
			fn: "datetime",
			code: `datetime(${n}, { fsp: 6, mode: "date" })`,
		}),
		timestamptz: () => ({
			// Values are UTC; DATETIME avoids MySQL's 2038 cutoff and implicit timezone conversion.
			fn: "datetime",
			code: `datetime(${n}, { fsp: 6, mode: "date" })`,
		}),
		date: () => ({ fn: "date", code: `date(${n}, { mode: "string" })` }),
		json: () => ({ fn: "json", code: `json(${n})` }),
		enum: () => ({
			fn: "varchar",
			code: `varchar(${n}, { length: ${enumLength(col)} })`,
		}),
	} satisfies Record<ColumnType, () => ColumnTypeCode>;
	const make = (dialect === "postgres" ? pgMap : mysqlMap)[col.type];
	if (!make)
		throw new DrizzleAdapterError(
			"IR_UNKNOWN_COLUMN_TYPE",
			`Column "${col.name}" has unknown type "${col.type}".`,
		);
	return make();
};

const referenceActionsCode = (col: ColumnIR): string => {
	const ref = col.references;
	if (!ref) return "";
	const parts: string[] = [];
	if (ref.onDelete) parts.push(`onDelete: ${JSON.stringify(ref.onDelete)}`);
	if (ref.onUpdate) parts.push(`onUpdate: ${JSON.stringify(ref.onUpdate)}`);
	return parts.length ? `, { ${parts.join(", ")} }` : "";
};

const columnCode = (
	dialect: Dialect,
	tableName: string,
	col: ColumnIR,
	exportNames: Map<string, string>,
	propsByTable: Map<string, Map<string, string>>,
): string => {
	const { code } = columnTypeCode(dialect, tableName, col);
	const modifiers: string[] = [];
	if (col.array && dialect === "postgres") modifiers.push("array()");
	if (col.primaryKey) modifiers.push("primaryKey()");
	else if (col.notNull) modifiers.push("notNull()");
	if (col.autoIncrement && dialect === "mysql")
		modifiers.push("autoincrement()");
	if (col.generated === "uuidv7") modifiers.push("$defaultFn(() => uuidv7())");
	if (col.onUpdateNow) modifiers.push("$onUpdate(() => new Date())");
	if (col.default !== null)
		modifiers.push(`default(${literalCode(col.default)})`);
	if (col.defaultNow) {
		modifiers.push(
			dialect === "mysql" &&
				(col.type === "timestamp" || col.type === "timestamptz")
				? 'default(sql.raw("CURRENT_TIMESTAMP(6)")).$defaultFn(() => new Date())'
				: "defaultNow()",
		);
	}
	if (col.unique) modifiers.push("unique()");
	if (col.references) {
		const ref = col.references;
		const targetExport = exportNames.get(ref.table);
		const targetProp =
			propsByTable.get(ref.table)?.get(ref.column) ??
			toCamelIdentifier(ref.column);
		if (targetExport)
			modifiers.push(
				`references(() => ${targetExport}.${targetProp}${referenceActionsCode(col)})`,
			);
	}
	return [code, ...modifiers].join(".");
};

const tableExtrasCode = (
	dialect: Dialect,
	table: TableIR,
	propsByTable: Map<string, Map<string, string>>,
): string[] => {
	const props = requiredMapValue(propsByTable, table.tableName);
	const extras: string[] = [];
	for (const col of table.columns) {
		if (col.type === "enum") {
			extras.push(
				`check(${JSON.stringify(enumCheckName(table, col))}, sql\`\${table.${requiredMapValue(props, col.name)}} in (${enumInList(col)})\`)`,
			);
		}
		for (const check of col.checks) {
			extras.push(
				`check(${JSON.stringify(check.name)}, sql\`${check.expression}\`)`,
			);
		}
	}
	for (const check of table.checks) {
		extras.push(
			`check(${JSON.stringify(check.name)}, sql.raw(${JSON.stringify(check.expression)}))`,
		);
	}
	for (const index of table.indexes) {
		const fn = index.unique ? "uniqueIndex" : "index";
		const cols = index.columns
			.map((column) => `table.${requiredMapValue(props, column)}`)
			.join(", ");
		const where =
			index.where && dialect === "postgres"
				? `.where(sql.raw(${JSON.stringify(index.where)}))`
				: "";
		extras.push(`${fn}(${JSON.stringify(index.name)}).on(${cols})${where}`);
	}
	for (const uc of table.uniqueConstraints) {
		const cols = uc.columns
			.map((column) => `table.${requiredMapValue(props, column)}`)
			.join(", ");
		extras.push(`unique(${JSON.stringify(uc.name)}).on(${cols})`);
	}
	return extras;
};

const importNames = (dialect: Dialect, ir: SchemaIR): SchemaImportNames => {
	const core = new Set<string>([
		dialect === "postgres" ? "pgTable" : "mysqlTable",
	]);
	const orm = new Set<string>();
	let usesUuidv7 = false;
	for (const table of Object.values(ir.tables)) {
		for (const col of table.columns) {
			core.add(columnTypeCode(dialect, table.tableName, col).fn);
			if (col.type === "enum" || col.checks.length > 0) {
				core.add("check");
				orm.add("sql");
			}
			if (col.generated === "uuidv7") usesUuidv7 = true;
			if (
				dialect === "mysql" &&
				col.defaultNow &&
				(col.type === "timestamp" || col.type === "timestamptz")
			) {
				orm.add("sql");
			}
		}
		if (table.checks.length > 0) {
			core.add("check");
			orm.add("sql");
		}
		if (
			dialect === "postgres" &&
			table.indexes.some((index) => index.where !== null)
		) {
			orm.add("sql");
		}
		if (table.indexes.some((i) => !i.unique)) core.add("index");
		if (table.indexes.some((i) => i.unique)) core.add("uniqueIndex");
		if (table.uniqueConstraints.length > 0) core.add("unique");
	}
	return { core: [...core].sort(), orm: [...orm].sort(), uuidv7: usesUuidv7 };
};

export const generateDrizzleSchemaSource = (
	provider: DrizzleProvider,
	ir: SchemaIR,
): string => {
	const dialect = providerToDialect(provider);
	validateIR(ir);
	const factory = dialect === "postgres" ? "pgTable" : "mysqlTable";
	const exportNames = tableExportNames(ir);
	const propsByTable = new Map<string, Map<string, string>>();
	for (const table of Object.values(ir.tables))
		propsByTable.set(table.tableName, columnPropertyNames(table));

	const relationsSource = generateRelationsSource(
		ir,
		exportNames,
		propsByTable,
	);
	const { core, orm, uuidv7: usesUuidv7 } = importNames(dialect, ir);
	if (relationsSource) orm.push("relations");

	const moduleName =
		dialect === "postgres" ? "drizzle-orm/pg-core" : "drizzle-orm/mysql-core";
	const ormLine = orm.length
		? `import { ${[...new Set(orm)].sort().join(", ")} } from "drizzle-orm"\n`
		: "";
	const uuidv7Line = usesUuidv7 ? `import { uuidv7 } from "uuidv7"\n` : "";
	const coreLine = `import { ${core.join(", ")} } from ${JSON.stringify(moduleName)}`;

	const tableBlocks = Object.values(ir.tables).map((table) => {
		const props = requiredMapValue(propsByTable, table.tableName);
		const columnLines = table.columns
			.map(
				(col) =>
					`  ${requiredMapValue(props, col.name)}: ${columnCode(dialect, table.tableName, col, exportNames, propsByTable)},`,
			)
			.join("\n");
		const extras = tableExtrasCode(dialect, table, propsByTable);
		const exportName = exportNames.get(table.tableName);
		if (extras.length === 0) {
			return `export const ${exportName} = ${factory}(${JSON.stringify(table.tableName)}, {\n${columnLines}\n})`;
		}
		return `export const ${exportName} = ${factory}(${JSON.stringify(table.tableName)}, {\n${columnLines}\n}, (table) => [\n  ${extras.join(",\n  ")},\n])`;
	});

	const blocks = [
		`${ormLine}${uuidv7Line}${coreLine}`,
		...(core.includes("customType") ? [DECIMAL_COLUMN_SOURCE] : []),
		...tableBlocks,
	];
	if (relationsSource) blocks.push(relationsSource);
	return `${blocks.join("\n\n")}\n`;
};
