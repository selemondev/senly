import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const RENAMES = [
	["MPESA_CLEARING", "PROVIDER_CLEARING"],
	["MPESA_B2C_UTILITY", "PROVIDER_PAYOUT_FLOAT"],
	["MPESA_FEES", "PROVIDER_FEES"],
] as const;

const ACCOUNTS = [
	"PROVIDER_CLEARING",
	"CUSTOMER_RECEIVABLE",
	"REVENUE",
	"DEFERRED_REVENUE",
	"REFUNDS_PAYABLE",
	"CREDITS_LIABILITY",
	"VAT_PAYABLE",
	"CUSTOMER_BALANCE",
	"PROVIDER_PAYOUT_FLOAT",
	"PAYOUTS_PAYABLE",
	"PROVIDER_FEES",
	"ROUNDING_DIFFERENCES",
] as const;

const PROVIDER_ACCOUNTS = [
	"PROVIDER_CLEARING",
	"PROVIDER_PAYOUT_FLOAT",
	"PROVIDER_FEES",
] as const;

const EXISTING_PROVIDER = "DARAJA";

const quoted = (values: readonly string[]): string =>
	values.map((value) => `'${value}'`).join(", ");

const exists = async (query: QueryFn, sql: string): Promise<boolean> =>
	Number((await query(sql)).rows[0]?.total ?? 0) > 0;

const postgresLabel = (label: string): string =>
	`select count(*) as total from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'ledger_account' and t.typnamespace = to_regnamespace(current_schema())::oid and e.enumlabel = '${label}'`;

const column = (dialect: SqlDialect, name: string): string =>
	`select count(*) as total from information_schema.columns where table_schema = ${dialect === "postgres" ? "current_schema()" : "database()"} and table_name = 'ledger_entries' and column_name = '${name}'`;

const providerDefault = (dialect: SqlDialect): string =>
	`select count(*) as total from information_schema.columns where table_schema = ${dialect === "postgres" ? "current_schema()" : "database()"} and table_name = 'ledger_entries' and column_name = 'provider' and column_default is not null`;

const hasNullProvider = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> => {
	if (!(await exists(query, column(dialect, "provider")))) return false;
	const accountColumn =
		dialect === "postgres" ? '"account"::text' : "cast(`account` as char)";
	const providerColumn = dialect === "postgres" ? '"provider"' : "`provider`";
	return exists(
		query,
		`select count(*) as total from ledger_entries where ${accountColumn} in (${quoted(PROVIDER_ACCOUNTS)}) and ${providerColumn} is null`,
	);
};

const mysqlRenamed =
	"select count(*) as total from information_schema.columns where table_schema = database() and table_name = 'ledger_entries' and column_name = 'account' and column_type like '%PROVIDER_CLEARING%'";

const mysqlMarker = (index: string, account: string): string =>
	`\`senly_${index}\` tinyint generated always as (case when \`account\` = '${account}' then 1 else null end) stored`;

const postgresStatements = (): StepStatement[] => [
	...RENAMES.map(([from, to]) => ({
		sql: `alter type "ledger_account" rename value '${from}' to '${to}'`,
		done: async (query: QueryFn) => !(await exists(query, postgresLabel(from))),
	})),
	{
		sql: `alter table "ledger_entries" add column "provider" varchar(50) collate pg_catalog.ucs_basic default '${EXISTING_PROVIDER}'`,
		done: async (query) =>
			(await exists(query, column("postgres", "provider"))) ||
			(await exists(query, column("postgres", "provider_next"))),
	},
	{
		sql: `alter table "ledger_entries" alter column "provider" drop default`,
		done: async (query) => !(await exists(query, providerDefault("postgres"))),
	},
	{
		sql: `alter table "ledger_entries" add column "provider_next" varchar(50) collate pg_catalog.ucs_basic generated always as (case when "provider" is null and "account" in (${quoted(PROVIDER_ACCOUNTS)}) then '${EXISTING_PROVIDER}' else "provider" end) stored`,
		done: async (query) =>
			(await exists(query, column("postgres", "provider_next"))) ||
			!(await hasNullProvider(query, "postgres")),
	},
	{
		sql: `do $$ begin alter table "ledger_entries" alter column "provider_next" drop expression, drop column "provider"; alter table "ledger_entries" rename column "provider_next" to "provider"; end $$`,
		done: async (query) =>
			!(await exists(query, column("postgres", "provider_next"))),
	},
];

const mysqlStatements = (): StepStatement[] => [
	{
		sql: `alter table \`ledger_entries\` add column \`account_next\` enum(${quoted(ACCOUNTS)}) generated always as (case \`account\` ${RENAMES.map(([from, to]) => `when '${from}' then '${to}'`).join(" ")} else cast(\`account\` as char) end) stored not null`,
		done: async (query) =>
			(await exists(query, mysqlRenamed)) ||
			(await exists(query, column("mysql", "account_next"))),
	},
	{
		sql: [
			"alter table `ledger_entries`",
			"drop index `ledger_entries_source_clearing_idx`,",
			"drop index `ledger_entries_source_b2c_utility_idx`,",
			"drop index `ledger_entries_account_idx`,",
			"drop column `senly_ledger_entries_source_clearing_idx`,",
			"drop column `senly_ledger_entries_source_b2c_utility_idx`,",
			"drop check `senly_enum_ledger_entries_account`,",
			"drop column `account`,",
			`change column \`account_next\` \`account\` enum(${quoted(ACCOUNTS)}) not null after \`entry_group_id\`,`,
			`add constraint \`senly_enum_ledger_entries_account\` check (\`account\` in (${quoted(ACCOUNTS)})),`,
			`add column ${mysqlMarker("ledger_entries_source_clearing_idx", "PROVIDER_CLEARING")},`,
			`add column ${mysqlMarker("ledger_entries_source_b2c_utility_idx", "PROVIDER_PAYOUT_FLOAT")},`,
			"add index `ledger_entries_account_idx` (`account`, `created_at`),",
			"add unique index `ledger_entries_source_clearing_idx` (`source_type`, `source_id`, `senly_ledger_entries_source_clearing_idx`),",
			"add unique index `ledger_entries_source_b2c_utility_idx` (`source_type`, `source_id`, `senly_ledger_entries_source_b2c_utility_idx`)",
		].join(" "),
		done: (query) => exists(query, mysqlRenamed),
	},
	{
		sql: `alter table \`ledger_entries\` add column \`provider\` varchar(50) character set utf8mb4 collate utf8mb4_0900_bin default '${EXISTING_PROVIDER}'`,
		done: (query) => exists(query, column("mysql", "provider")),
	},
	{
		sql: "alter table `ledger_entries` alter column `provider` set default null",
		done: async (query) => !(await exists(query, providerDefault("mysql"))),
	},
	{
		sql: `alter table \`ledger_entries\` add column \`provider_next\` varchar(50) character set utf8mb4 collate utf8mb4_0900_bin generated always as (case when \`provider\` is null and \`account\` in (${quoted(PROVIDER_ACCOUNTS)}) then '${EXISTING_PROVIDER}' else \`provider\` end) stored`,
		done: async (query) =>
			(await exists(query, column("mysql", "provider_next"))) ||
			!(await hasNullProvider(query, "mysql")),
	},
	{
		sql: "alter table `ledger_entries` drop column `provider`, change column `provider_next` `provider` varchar(50) character set utf8mb4 collate utf8mb4_0900_bin",
		done: async (query) =>
			!(await exists(query, column("mysql", "provider_next"))),
	},
];

const postgresIndexesRenamed =
	"select count(*) as total from pg_indexes where schemaname = current_schema() and ((indexname = 'ledger_entries_source_clearing_idx' and indexdef like '%PROVIDER_CLEARING%') or (indexname = 'ledger_entries_source_b2c_utility_idx' and indexdef like '%PROVIDER_PAYOUT_FLOAT%'))";

const mysqlMarkersRenamed =
	"select count(*) as total from information_schema.columns where table_schema = database() and table_name = 'ledger_entries' and ((column_name = 'senly_ledger_entries_source_clearing_idx' and generation_expression like '%PROVIDER_CLEARING%') or (column_name = 'senly_ledger_entries_source_b2c_utility_idx' and generation_expression like '%PROVIDER_PAYOUT_FLOAT%'))";

export const providerLedgerAccounts: MigrationStep = {
	id: "2026-11-22-01-provider-ledger-accounts",
	position: "before_diff",
	tables: ["ledger_entries"],
	statements: (dialect) =>
		dialect === "postgres" ? postgresStatements() : mysqlStatements(),
	isApplied: async (query, dialect) =>
		Number(
			(
				await query(
					dialect === "postgres" ? postgresIndexesRenamed : mysqlMarkersRenamed,
				)
			).rows[0]?.total ?? 0,
		) === 2 &&
		(await exists(query, column(dialect, "provider"))) &&
		!(await exists(query, column(dialect, "provider_next"))) &&
		!(await exists(query, providerDefault(dialect))) &&
		!(await hasNullProvider(query, dialect)),
};
