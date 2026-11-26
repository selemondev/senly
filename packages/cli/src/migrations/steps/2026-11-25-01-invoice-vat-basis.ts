import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement, StepWindow } from "../step";

const TABLE = "invoices";
const COLUMN = "vat_basis";
const DEFAULT_BASIS = "cash";
const MYSQL_DOMAIN_CHECK = "senly_domain_f4433910";
const POSTGRES_TYPE = "varchar(10) collate pg_catalog.ucs_basic";
const MYSQL_TYPE = "varchar(10) character set utf8mb4 collate utf8mb4_0900_bin";

const schemaOf = (dialect: SqlDialect): string =>
	dialect === "postgres" ? "current_schema()" : "database()";

const countOf = async (
	query: QueryFn,
	sql: string,
	params?: unknown[],
): Promise<number> => Number((await query(sql, params)).rows[0]?.total ?? 0);

const countColumn = (
	query: QueryFn,
	dialect: SqlDialect,
	condition: string,
): Promise<number> =>
	countOf(
		query,
		`select count(*) as total from information_schema.columns where table_schema = ${schemaOf(dialect)} and table_name = '${TABLE}' and column_name = '${COLUMN}'${condition}`,
	);

const columnExists = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> => (await countColumn(query, dialect, "")) === 1;

const hasNoDefault = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> =>
	(await countColumn(query, dialect, " and column_default is null")) === 1;

const columnStatements = (dialect: SqlDialect): StepStatement[] =>
	dialect === "postgres"
		? [
				{
					sql: `alter table "${TABLE}" add column if not exists "${COLUMN}" ${POSTGRES_TYPE} default '${DEFAULT_BASIS}'`,
					done: (query) => columnExists(query, "postgres"),
				},
				{
					sql: `alter table "${TABLE}" alter column "${COLUMN}" drop default`,
					done: (query) => hasNoDefault(query, "postgres"),
				},
			]
		: [
				{
					sql: `alter table \`${TABLE}\` add column \`${COLUMN}\` ${MYSQL_TYPE} default '${DEFAULT_BASIS}', add constraint \`${MYSQL_DOMAIN_CHECK}\` check (\`${COLUMN}\` is null or locate(char(0), \`${COLUMN}\`) = 0)`,
					done: (query) => columnExists(query, "mysql"),
				},
				{
					sql: `alter table \`${TABLE}\` alter column \`${COLUMN}\` set default null`,
					done: (query) => hasNoDefault(query, "mysql"),
				},
			];

const quote = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const unfinalizedStampedCount = (
	query: QueryFn,
	dialect: SqlDialect,
	range = "",
	params?: unknown[],
): Promise<number> => {
	const q = (name: string) => quote(dialect, name);
	return countOf(
		query,
		`select count(*) as total from ${q(TABLE)} where ${q("finalized_at")} is null and ${q(COLUMN)} is not null${range}`,
		params,
	);
};

const clearDraftsStatements = (
	dialect: SqlDialect,
	window: StepWindow | null,
): StepStatement[] => {
	if (window === null) return [];
	const q = (name: string) => quote(dialect, name);
	const range =
		dialect === "postgres"
			? ` and "id" > $1 and "id" <= $2`
			: " and `id` > ? and `id` <= ?";
	const params = [window.after, window.upTo];
	return [
		{
			sql: `update ${q(TABLE)} set ${q(COLUMN)} = null where ${q("finalized_at")} is null and ${q(COLUMN)} is not null${range}`,
			params,
			done: async (query) =>
				(await unfinalizedStampedCount(query, dialect, range, params)) === 0,
		},
	];
};

export const invoiceVatBasisColumn: MigrationStep = {
	id: "2026-11-25-01-invoice-vat-basis-column",
	position: "before_diff",
	tables: [TABLE],
	statements: columnStatements,
	isApplied: async (query, dialect) =>
		(await columnExists(query, dialect)) &&
		(await hasNoDefault(query, dialect)),
};

export const invoiceVatBasisClearDrafts: MigrationStep = {
	id: "2026-11-25-02-invoice-vat-basis-clear-drafts",
	position: "after_diff",
	tables: [TABLE],
	window: { table: TABLE, size: 1000 },
	statements: clearDraftsStatements,
	isApplied: async (query, dialect) =>
		(await columnExists(query, dialect)) &&
		(await unfinalizedStampedCount(query, dialect)) === 0,
};
