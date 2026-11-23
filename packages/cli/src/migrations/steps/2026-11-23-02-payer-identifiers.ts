import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const METHODS = "payment_methods";
const OLD_UNIQUE = "payment_method_customer_phone_idx";
const NEW_UNIQUE = "payment_method_customer_payer_idx";

const RENAMES = [
	{
		table: "payouts",
		from: "phone_number",
		to: "recipient_identifier",
		checks: ["senly_domain_546ed2d9", "senly_domain_fb36f048"],
		mysqlCheck: "string",
	},
	{
		table: "payment_receipts",
		from: "payer_phone_number_is_masked",
		to: "payer_is_masked",
		checks: ["senly_domain_65283f28", "senly_domain_4c643b95"],
		mysqlCheck: "boolean",
	},
] as const;

const MYSQL_STRING = "character set utf8mb4 collate utf8mb4_0900_bin";

const schemaOf = (dialect: SqlDialect): string =>
	dialect === "postgres" ? "current_schema()" : "database()";

const exists = async (query: QueryFn, sql: string): Promise<boolean> =>
	Number((await query(sql)).rows[0]?.total ?? 0) > 0;

const columnExists = (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
	column: string,
): Promise<boolean> =>
	exists(
		query,
		`select count(*) as total from information_schema.columns where table_schema = ${schemaOf(dialect)} and table_name = '${table}' and column_name = '${column}'`,
	);

const indexExists = (
	query: QueryFn,
	dialect: SqlDialect,
	name: string,
): Promise<boolean> =>
	exists(
		query,
		dialect === "postgres"
			? `select count(*) as total from pg_indexes where schemaname = current_schema() and tablename = '${METHODS}' and indexname = '${name}'`
			: `select count(*) as total from information_schema.statistics where table_schema = database() and table_name = '${METHODS}' and index_name = '${name}'`,
	);

const phoneDropped = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> =>
	!(await columnExists(query, dialect, METHODS, "phone_number"));

const stringCheck = (name: string, column: string): string =>
	`add constraint \`${name}\` check (\`${column}\` is null or locate(char(0), \`${column}\`) = 0)`;

const booleanCheck = (name: string, column: string): string =>
	`add constraint \`${name}\` check (\`${column}\` is null or \`${column}\` in (false, true))`;

const payerStatements = (dialect: SqlDialect): StepStatement[] =>
	dialect === "postgres"
		? [
				{
					sql: `alter table "${METHODS}" add column if not exists "payer_type" varchar(32) collate pg_catalog.ucs_basic, add column if not exists "payer_identifier" varchar(255) collate pg_catalog.ucs_basic, add column if not exists "payer_hash" varchar(64) collate pg_catalog.ucs_basic`,
					done: (query) => columnExists(query, dialect, METHODS, "payer_hash"),
				},
				{
					sql: `update "${METHODS}" set "payer_type" = 'phone', "payer_identifier" = "phone_number" where "payer_identifier" is null`,
					done: (query) => phoneDropped(query, dialect),
				},
				{
					sql: `alter table "${METHODS}" alter column "payer_type" set not null, alter column "payer_identifier" set not null, drop column "phone_number"`,
					done: (query) => phoneDropped(query, dialect),
				},
				{
					sql: `create unique index if not exists "${NEW_UNIQUE}" on "${METHODS}" ("customer_id", "payer_type", "payer_identifier") where "deleted" = false`,
					done: (query) => indexExists(query, dialect, NEW_UNIQUE),
				},
			]
		: [
				{
					sql: `alter table \`${METHODS}\` add column \`payer_type\` varchar(32) ${MYSQL_STRING}, add column \`payer_identifier\` varchar(255) ${MYSQL_STRING}, add column \`payer_hash\` varchar(64) ${MYSQL_STRING}, ${stringCheck("senly_domain_0a7d4253", "payer_type")}, ${stringCheck("senly_domain_9c15fb6a", "payer_identifier")}, ${stringCheck("senly_domain_cf808fab", "payer_hash")}`,
					done: (query) => columnExists(query, dialect, METHODS, "payer_hash"),
				},
				{
					sql: `update \`${METHODS}\` set \`payer_type\` = 'phone', \`payer_identifier\` = \`phone_number\` where \`payer_identifier\` is null`,
					done: (query) => phoneDropped(query, dialect),
				},
				{
					sql: `alter table \`${METHODS}\` drop index \`${OLD_UNIQUE}\`, drop column \`senly_${OLD_UNIQUE}\`, drop check \`senly_domain_7c90c3ad\`, drop column \`phone_number\`, modify column \`payer_type\` varchar(32) ${MYSQL_STRING} not null, modify column \`payer_identifier\` varchar(255) ${MYSQL_STRING} not null`,
					done: (query) => phoneDropped(query, dialect),
				},
				{
					sql: `alter table \`${METHODS}\` add column \`senly_${NEW_UNIQUE}\` tinyint generated always as (case when \`deleted\` = false then 1 else null end) stored, add unique index \`${NEW_UNIQUE}\` (\`customer_id\`, \`payer_type\`, \`payer_identifier\`, \`senly_${NEW_UNIQUE}\`)`,
					done: (query) => indexExists(query, dialect, NEW_UNIQUE),
				},
			];

const renameStatements = (dialect: SqlDialect): StepStatement[] =>
	RENAMES.map(
		({ table, from, to, checks: [oldCheck, newCheck], mysqlCheck }) => ({
			sql:
				dialect === "postgres"
					? `alter table "${table}" rename column "${from}" to "${to}"`
					: `alter table \`${table}\` drop check \`${oldCheck}\`, rename column \`${from}\` to \`${to}\`, ${mysqlCheck === "string" ? stringCheck(newCheck, to) : booleanCheck(newCheck, to)}`,
			done: (query) => columnExists(query, dialect, table, to),
		}),
	);

const statementsFor = (dialect: SqlDialect): StepStatement[] => [
	...payerStatements(dialect),
	...renameStatements(dialect),
];

export const payerIdentifiers: MigrationStep = {
	id: "2026-11-23-02-payer-identifiers",
	position: "before_diff",
	tables: [METHODS, ...RENAMES.map(({ table }) => table)],
	statements: statementsFor,
	isApplied: async (query, dialect) => {
		for (const statement of statementsFor(dialect)) {
			if (!(await statement.done?.(query))) return false;
		}
		return true;
	},
};
