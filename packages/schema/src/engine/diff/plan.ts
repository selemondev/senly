import { toSchemaIR } from "../compiler.js";
import { requiredSessionSQL, stringLiteral } from "../generators/literals.js";
import { renderColumnType } from "../generators/mysql-emulation.js";
import {
	renderColumn,
	renderEnumTypes,
	renderTableSQL,
} from "../generators/sql.js";
import { renderMutationGuard } from "../generators/triggers.js";
import type { LiveColumn, LiveSchema, LiveTable } from "../introspect/index.js";
import type { ColumnIR, Dialect, SchemaInput, TableIR } from "../ir.js";
import {
	quoteIdentifier,
	truncateIdentifier,
} from "../validators/identifiers.js";

export interface PlannedStatement {
	sql: string;
	table: string;
	kind: "create" | "add-column" | "add-index" | "alter" | "drop";
}

/** A destructive change held back until the caller accepts data loss. */
export interface MigrationRefusal {
	table: string;
	column?: string;
	reason: string;
}

export interface MigrationPlan {
	/** Run in order, one driver call each. */
	statements: PlannedStatement[];
	refusals: MigrationRefusal[];
	/** Session settings the statements assume; run them first on the same connection. Empty when nothing is planned. */
	session: string[];
	upToDate: boolean;
}

export interface DiffSchemaInput {
	/** A compiled schema such as `billing.$schema`, or any input `generateSQL` accepts. */
	schema: unknown;
	live: LiveSchema;
	dialect: Dialect;
	acceptDataLoss?: boolean;
}

/** The type as the live catalog spells it once the generated DDL has run; see `introspect`. */
const catalogType = (dialect: Dialect, column: ColumnIR): string => {
	const length = column.length ?? 191;
	const precision = column.precision ?? 65;
	const scale = column.scale ?? 30;
	const postgres = dialect === "postgres";
	switch (column.type) {
		case "id":
		case "bigint":
			return "bigint";
		case "uuid":
			return postgres ? "uuid" : "varchar(36)";
		case "string":
			return postgres ? `character varying(${length})` : `varchar(${length})`;
		case "enum":
			if (postgres && column.enumName) {
				return truncateIdentifier(column.enumName);
			}
			if (!postgres && column.enumValues?.length) {
				return `enum(${column.enumValues.map((value) => stringLiteral(dialect, value)).join(",")})`;
			}
			return postgres ? `character varying(${length})` : `varchar(${length})`;
		case "text":
			return "text";
		case "integer":
			return postgres ? "integer" : "int";
		case "boolean":
			return postgres ? "boolean" : "tinyint(1)";
		case "timestamp":
			return postgres ? "timestamp(6) without time zone" : "datetime(6)";
		case "timestamptz":
			return postgres ? "timestamp(6) with time zone" : "datetime(6)";
		case "date":
			return "date";
		case "json":
			return postgres ? "jsonb" : "json";
		case "decimal":
			return postgres
				? `numeric(${precision},${scale})`
				: `decimal(${precision},${scale})`;
	}
	const unhandled: never = column.type;
	throw new Error(`No catalog type for column type "${String(unhandled)}".`);
};

const VARCHAR = /^(?:character varying|varchar)\((\d+)\)$/;
const DECIMAL = /^(?:numeric|decimal)\((\d+),(\d+)\)$/;

/** Conversions every existing value survives unchanged. */
const widens = (from: string, to: string): boolean => {
	const fromLength = VARCHAR.exec(from)?.[1];
	if (fromLength !== undefined) {
		const toLength = VARCHAR.exec(to)?.[1];
		if (toLength !== undefined) return Number(toLength) >= Number(fromLength);
		return to === "text";
	}
	if (to === "bigint") {
		return from === "smallint" || from === "integer" || from === "int";
	}
	const fromDecimal = DECIMAL.exec(from);
	const toDecimal = DECIMAL.exec(to);
	if (fromDecimal && toDecimal) {
		const [, fromPrecision, fromScale] = fromDecimal.map(Number);
		const [, toPrecision, toScale] = toDecimal.map(Number);
		return (
			toScale! >= fromScale! &&
			toPrecision! - toScale! >= fromPrecision! - fromScale!
		);
	}
	return false;
};

/** Serial pseudo-types only exist in CREATE; ALTER needs the integer type behind them. */
const postgresAlterType = (column: ColumnIR): string =>
	renderColumnType("postgres", column)
		.replace(/^bigserial$/, "bigint")
		.replace(/^serial$/, "integer");

/** Plans the DDL that brings `live` to the compiled schema; destructive changes become refusals unless accepted. */
export const diffSchema = (input: DiffSchemaInput): MigrationPlan => {
	const { dialect, acceptDataLoss = false } = input;
	// SAFETY: toSchemaIR validates whatever it is handed and throws a SchemaError on anything that is not a schema.
	const schema = toSchemaIR(input.schema as SchemaInput);
	const liveTables = new Map(
		input.live.tables.map((table) => [table.name, table]),
	);
	const liveTypes = new Set(
		input.live.tables.flatMap((table) =>
			table.columns.map((column) => column.type),
		),
	);

	const statements: PlannedStatement[] = [];
	// Created tables' cross-table DDL waits until every table exists, in generateSQL's order: keys, then triggers.
	const foreignKeys: PlannedStatement[] = [];
	const triggers: PlannedStatement[] = [];
	const guards: PlannedStatement[] = [];
	const refusals: MigrationRefusal[] = [];
	const enumsNeeded = new Map<string, string>();
	const needEnums = (table: string, columns: readonly ColumnIR[]) => {
		for (const column of columns) {
			if (!column.enumName) continue;
			const name = truncateIdentifier(column.enumName);
			if (!enumsNeeded.has(name)) enumsNeeded.set(name, table);
		}
	};

	for (const table of schema.tables) {
		const name = truncateIdentifier(table.name);
		const rendered = renderTableSQL(dialect, table);
		const live = liveTables.get(name);
		if (!live) {
			needEnums(name, Object.values(table.columns));
			const create = (sql: string): PlannedStatement => ({
				sql,
				table: name,
				kind: "create",
			});
			statements.push(
				...[
					rendered.create,
					...rendered.columns.map((entry) => entry.sql),
					...rendered.indexes.map((entry) => entry.sql),
				].map(create),
			);
			foreignKeys.push(...rendered.foreignKeys.map(create));
			triggers.push(...rendered.triggers.map(create));
			guards.push(...renderMutationGuard(dialect, table).map(create));
			continue;
		}
		const changes = diffTable(dialect, table, live, acceptDataLoss);
		needEnums(name, changes.enumColumns);
		statements.push(...changes.statements);
		refusals.push(...changes.refusals);
		const liveColumns = new Set(live.columns.map((column) => column.name));
		const liveIndexes = new Set(live.indexes.map((index) => index.name));
		for (const column of rendered.columns) {
			if (liveColumns.has(column.name)) continue;
			statements.push({ sql: column.sql, table: name, kind: "add-column" });
		}
		for (const index of rendered.indexes) {
			if (liveIndexes.has(index.name)) continue;
			statements.push({ sql: index.sql, table: name, kind: "add-index" });
		}
		const expected = new Set([
			...Object.values(table.columns).map((column) =>
				truncateIdentifier(column.name),
			),
			...rendered.columns.map((column) => column.name),
		]);
		for (const column of live.columns) {
			if (expected.has(column.name)) continue;
			if (!acceptDataLoss) {
				refusals.push({
					table: name,
					column: column.name,
					reason: `Column "${name}.${column.name}" exists in the database but not in the schema. Dropping it deletes the data it holds.`,
				});
				continue;
			}
			statements.push({
				sql: `alter table ${quoteIdentifier(dialect, name)} drop column ${quoteIdentifier(dialect, column.name)};`,
				table: name,
				kind: "drop",
			});
		}
	}

	const enums = renderEnumTypes(dialect, schema.tables).flatMap((entry) => {
		const table = enumsNeeded.get(entry.name);
		if (table === undefined || liveTypes.has(entry.name)) return [];
		return [{ sql: entry.sql, table, kind: "create" as const }];
	});
	const planned = [
		...enums,
		...statements,
		...foreignKeys,
		...triggers,
		...guards,
	];
	return {
		statements: planned,
		refusals,
		session: planned.length > 0 ? requiredSessionSQL(dialect) : [],
		upToDate: planned.length === 0 && refusals.length === 0,
	};
};

interface TableChanges {
	statements: PlannedStatement[];
	refusals: MigrationRefusal[];
	/** Columns added or retyped, whose enum types must exist first. */
	enumColumns: ColumnIR[];
}

const diffTable = (
	dialect: Dialect,
	table: TableIR,
	live: LiveTable,
	acceptDataLoss: boolean,
): TableChanges => {
	const name = truncateIdentifier(table.name);
	const quotedTable = quoteIdentifier(dialect, name);
	const liveColumns = new Map(
		live.columns.map((column) => [column.name, column]),
	);
	const declared = Object.values(table.columns);
	const composite = declared.filter((column) => column.primaryKey).length > 1;
	const statements: PlannedStatement[] = [];
	const refusals: MigrationRefusal[] = [];
	const enumColumns: ColumnIR[] = [];
	const alter = (sql: string) =>
		statements.push({ sql, table: name, kind: "alter" });

	for (const column of declared) {
		const columnName = truncateIdentifier(column.name);
		const current: LiveColumn | undefined = liveColumns.get(columnName);
		if (!current) {
			enumColumns.push(column);
			statements.push({
				sql: `alter table ${quotedTable} add column ${renderColumn(dialect, column, composite)};`,
				table: name,
				kind: "add-column",
			});
			continue;
		}

		const label = `"${name}.${columnName}"`;
		const expectedType = catalogType(dialect, column);
		const retype = expectedType !== current.type;
		const retypeIsLossy = retype && !widens(current.type, expectedType);
		const tighten = current.nullable && !column.nullable;
		const relax = !current.nullable && column.nullable;
		if (retypeIsLossy && !acceptDataLoss) {
			refusals.push({
				table: name,
				column: columnName,
				reason: `Column ${label} is ${current.type} in the database and ${expectedType} in the schema. Converting it can lose or reject existing values.`,
			});
		}
		if (tighten && !acceptDataLoss) {
			refusals.push({
				table: name,
				column: columnName,
				reason: `Column ${label} allows empty values in the database but the schema requires one. Rows without a value would block the change.`,
			});
		}
		const applyRetype = retype && (!retypeIsLossy || acceptDataLoss);
		const applyTighten = tighten && acceptDataLoss;
		if (applyRetype) enumColumns.push(column);

		const quotedColumn = quoteIdentifier(dialect, columnName);
		if (dialect === "mysql") {
			// MODIFY restates the whole definition, so it waits until every part of the change is allowed.
			const blocked = (retypeIsLossy || tighten) && !acceptDataLoss;
			if ((retype || tighten || relax) && !blocked) {
				alter(
					`alter table ${quotedTable} modify column ${renderColumn(dialect, { ...column, primaryKey: false, unique: false })};`,
				);
			}
			continue;
		}
		if (applyRetype) {
			const type = postgresAlterType(column);
			alter(
				`alter table ${quotedTable} alter column ${quotedColumn} type ${type} using ${quotedColumn}::${type.replace(/ collate .*$/, "")};`,
			);
		}
		if (applyTighten) {
			alter(
				`alter table ${quotedTable} alter column ${quotedColumn} set not null;`,
			);
		}
		if (relax) {
			alter(
				`alter table ${quotedTable} alter column ${quotedColumn} drop not null;`,
			);
		}
	}
	return { statements, refusals, enumColumns };
};
