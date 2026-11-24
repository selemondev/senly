import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const PROVIDER_TYPE = "provider_type";

const COLUMNS = [
	{ table: "agent_orders", column: "provider", check: "senly_domain_c580e3e8" },
	{ table: "agent_quotes", column: "provider", check: "senly_domain_0a1fdb88" },
	{
		table: "payment_intents",
		column: "payment_provider",
		check: "senly_domain_65af5bfe",
	},
	{
		table: "payment_methods",
		column: "payment_provider",
		check: "senly_domain_e0722f7b",
	},
	{
		table: "payment_receipts",
		column: "payment_provider",
		check: "senly_domain_b41ec3b0",
	},
	{
		table: "payouts",
		column: "payment_provider",
		check: "senly_domain_1043d82f",
	},
	{
		table: "provider_callbacks",
		column: "provider",
		check: "senly_domain_61a4ef59",
	},
	{
		table: "refunds",
		column: "payment_provider",
		check: "senly_domain_92efecd3",
	},
	{
		table: "transactions",
		column: "payment_provider",
		check: "senly_domain_891b2a8f",
	},
] as const;

const RENAMED_ON_POSTGRES = [
	"payment_receipts",
	"payouts",
	"refunds",
	"transactions",
] as const;

const countOf = async (query: QueryFn, sql: string): Promise<number> =>
	Number((await query(sql)).rows[0]?.total ?? 0);

const isString = async (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
	column: string,
): Promise<boolean> =>
	(await countOf(
		query,
		`select count(*) as total from information_schema.columns where table_schema = ${dialect === "postgres" ? "current_schema()" : "database()"} and table_name = '${table}' and column_name = '${column}' and data_type not in ('character varying', 'varchar')`,
	)) === 0;

const postgresStatements = (): StepStatement[] => [
	...[
		...COLUMNS,
		...RENAMED_ON_POSTGRES.map((table) => ({ table, column: "provider" })),
	].map(({ table, column }) => ({
		sql: `alter table "${table}" alter column "${column}" drop default, alter column "${column}" type varchar(50) collate pg_catalog.ucs_basic using "${column}"::text`,
		done: (query: QueryFn) => isString(query, "postgres", table, column),
	})),
	{
		sql: `drop type if exists "${PROVIDER_TYPE}"`,
		done: async (query: QueryFn) =>
			(await countOf(
				query,
				`select count(*) as total from pg_type where typname = '${PROVIDER_TYPE}' and typnamespace = to_regnamespace(current_schema())::oid`,
			)) === 0,
	},
];

const mysqlStatements = (): StepStatement[] =>
	COLUMNS.map(({ table, column, check }) => ({
		sql: `alter table \`${table}\` drop check \`senly_enum_${table}_${column}\`, modify column \`${column}\` varchar(50) character set utf8mb4 collate utf8mb4_0900_bin not null, add constraint \`${check}\` check (\`${column}\` is null or locate(char(0), \`${column}\`) = 0)`,
		done: (query: QueryFn) => isString(query, "mysql", table, column),
	}));

const statementsFor = (dialect: SqlDialect): StepStatement[] =>
	dialect === "postgres" ? postgresStatements() : mysqlStatements();

export const providerTypeRetype: MigrationStep = {
	id: "2026-11-22-03-provider-type-retype",
	position: "before_diff",
	tables: COLUMNS.map(({ table }) => table),
	statements: statementsFor,
	isApplied: async (query, dialect) => {
		for (const statement of statementsFor(dialect)) {
			if (!(await statement.done?.(query))) return false;
		}
		return true;
	},
};
