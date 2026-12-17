import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const CURRENCY_TYPE = "currency_type";
const FIXTURE_CURRENCY = "KES";

const RETYPED = [
	{ table: "agent_orders", check: "senly_domain_63f23716" },
	{ table: "agent_quotes", check: "senly_domain_df5adeb6" },
	{ table: "credit_notes", check: "senly_domain_0af6c27a" },
	{ table: "customer_balance_transactions", check: "senly_domain_57808a46" },
	{ table: "discount_redemptions", check: "senly_domain_4fdf62b7" },
	{ table: "invoice_line_items", check: "senly_domain_df9fdfdc" },
	{ table: "invoices", check: "senly_domain_40aabd41" },
	{ table: "ledger_entries", check: "senly_domain_efd8a4b3" },
	{ table: "payment_intents", check: "senly_domain_52c536c1" },
	{ table: "payment_receipts", check: "senly_domain_18f4de87" },
	{ table: "payouts", check: "senly_domain_92216558" },
	{ table: "price_tiers", check: "senly_domain_be92e24c" },
	{ table: "prices", check: "senly_domain_835f060f" },
	{ table: "refunds", check: "senly_domain_18ffb1bc" },
	{ table: "transactions", check: "senly_domain_85a0b878" },
] as const;

const ADDED = [
	{ table: "subscriptions", check: "senly_domain_c821aaad" },
	{ table: "checkout_sessions", check: "senly_domain_15a6c373" },
	{ table: "payment_links", check: "senly_domain_4750d077" },
	{ table: "revenue_recognition_slices", check: "senly_domain_203d1a63" },
	{ table: "provider_callbacks", check: "senly_domain_386900ef" },
] as const;

const countOf = async (query: QueryFn, sql: string): Promise<number> =>
	Number((await query(sql)).rows[0]?.total ?? 0);

const countCurrencyColumns = (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
	condition: string,
): Promise<number> =>
	countOf(
		query,
		`select count(*) as total from information_schema.columns where table_schema = ${dialect === "postgres" ? "current_schema()" : "database()"} and table_name = '${table}' and column_name = 'currency'${condition}`,
	);

const isString = async (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
): Promise<boolean> =>
	(await countCurrencyColumns(
		query,
		dialect,
		table,
		" and data_type not in ('character varying', 'varchar')",
	)) === 0;

const exists = async (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
): Promise<boolean> =>
	(await countCurrencyColumns(query, dialect, table, "")) === 1;

const hasNoDefault = async (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
): Promise<boolean> =>
	(await countCurrencyColumns(
		query,
		dialect,
		table,
		" and column_default is null",
	)) === 1;

const POSTGRES_TYPE = "varchar(3) collate pg_catalog.ucs_basic";
const MYSQL_TYPE =
	"varchar(3) character set utf8mb4 collate utf8mb4_0900_bin not null";

const mysqlDomainCheck = (check: string): string =>
	`add constraint \`${check}\` check (\`currency\` is null or locate(char(0), \`currency\`) = 0)`;

const postgresStatements = (): StepStatement[] => [
	...RETYPED.map(({ table }) => ({
		sql: `alter table "${table}" alter column "currency" drop default, alter column "currency" type ${POSTGRES_TYPE} using "currency"::text`,
		done: (query: QueryFn) => isString(query, "postgres", table),
	})),
	{
		sql: `drop type if exists "${CURRENCY_TYPE}"`,
		done: async (query: QueryFn) =>
			(await countOf(
				query,
				`select count(*) as total from pg_type where typname = '${CURRENCY_TYPE}' and typnamespace = to_regnamespace(current_schema())::oid`,
			)) === 0,
	},
	...ADDED.flatMap(({ table }) => [
		{
			sql: `alter table "${table}" add column if not exists "currency" ${POSTGRES_TYPE} not null default '${FIXTURE_CURRENCY}'`,
			done: (query: QueryFn) => exists(query, "postgres", table),
		},
		{
			sql: `alter table "${table}" alter column "currency" drop default`,
			done: (query: QueryFn) => hasNoDefault(query, "postgres", table),
		},
	]),
];

const mysqlStatements = (): StepStatement[] => [
	...RETYPED.map(({ table, check }) => ({
		sql: `alter table \`${table}\` drop check \`senly_enum_${table}_currency\`, modify column \`currency\` ${MYSQL_TYPE}, ${mysqlDomainCheck(check)}`,
		done: (query: QueryFn) => isString(query, "mysql", table),
	})),
	...ADDED.flatMap(({ table, check }) => [
		{
			sql: `alter table \`${table}\` add column \`currency\` ${MYSQL_TYPE} default '${FIXTURE_CURRENCY}', ${mysqlDomainCheck(check)}`,
			done: (query: QueryFn) => exists(query, "mysql", table),
		},
		{
			sql: `alter table \`${table}\` alter column \`currency\` drop default`,
			done: (query: QueryFn) => hasNoDefault(query, "mysql", table),
		},
	]),
];

const statementsFor = (dialect: SqlDialect): StepStatement[] =>
	dialect === "postgres" ? postgresStatements() : mysqlStatements();

export const currencyColumns: MigrationStep = {
	id: "2026-11-24-07-currency-columns",
	position: "before_diff",
	tables: [...RETYPED, ...ADDED].map(({ table }) => table),
	statements: statementsFor,
	isApplied: async (query, dialect) => {
		for (const statement of statementsFor(dialect)) {
			if (!(await statement.done?.(query))) return false;
		}
		return true;
	},
};
