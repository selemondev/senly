import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const REVERSE_RENAMES = [
	["PROVIDER_CLEARING", "MPESA_CLEARING"],
	["PROVIDER_PAYOUT_FLOAT", "MPESA_B2C_UTILITY"],
	["PROVIDER_FEES", "MPESA_FEES"],
] as const;

const REVERSE_ACCOUNTS = [
	"MPESA_CLEARING",
	"CUSTOMER_RECEIVABLE",
	"REVENUE",
	"DEFERRED_REVENUE",
	"REFUNDS_PAYABLE",
	"CREDITS_LIABILITY",
	"VAT_PAYABLE",
	"CUSTOMER_BALANCE",
	"MPESA_B2C_UTILITY",
	"PAYOUTS_PAYABLE",
	"MPESA_FEES",
	"ROUNDING_DIFFERENCES",
] as const;

const EXISTING_PROVIDER = "DARAJA";
const PROVIDER_CHECK = "ledger_entries_provider_check";
const REVERSE_GUARD_CHECK = "senly_reverse_daraja_only_check";
const FORWARD_STEP_ID = "2026-11-22-01-provider-ledger-accounts";

const quoted = (values: readonly string[]): string =>
	values.map((value) => `'${value}'`).join(", ");

const exists = async (query: QueryFn, sql: string): Promise<boolean> =>
	Number((await query(sql)).rows[0]?.total ?? 0) > 0;

const postgresLabel = (label: string): string =>
	`select count(*) as total from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'ledger_account' and t.typnamespace = to_regnamespace(current_schema())::oid and e.enumlabel = '${label}'`;

const postgresConstraint = (name: string): string =>
	`select count(*) as total from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = current_schema() and t.relname = 'ledger_entries' and c.conname = '${name}'`;

const mysqlCheck = (name: string): string =>
	`select count(*) as total from information_schema.table_constraints where constraint_schema = database() and table_name = 'ledger_entries' and constraint_type = 'CHECK' and constraint_name = '${name}'`;

const mysqlColumn = (name: string): string =>
	`select count(*) as total from information_schema.columns where table_schema = database() and table_name = 'ledger_entries' and column_name = '${name}'`;

const mysqlReversed =
	"select count(*) as total from information_schema.columns where table_schema = database() and table_name = 'ledger_entries' and column_name = 'account' and column_type like '%MPESA_CLEARING%'";

const mysqlMarker = (index: string, account: string): string =>
	`\`senly_${index}\` tinyint generated always as (case when \`account\` = '${account}' then 1 else null end) stored`;

const hasForwardMigrationRecord = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> => {
	const schemaOf = dialect === "postgres" ? "current_schema()" : "database()";
	const tablePresent = await exists(
		query,
		`select count(*) as total from information_schema.tables where table_schema = ${schemaOf} and table_name = 'senly_migrations'`,
	);
	if (!tablePresent) return false;
	return exists(
		query,
		`select count(*) as total from senly_migrations where id = '${FORWARD_STEP_ID}'`,
	);
};

const clearForwardMigrationStatement = (
	dialect: SqlDialect,
): StepStatement => ({
	sql: `delete from ${dialect === "postgres" ? '"senly_migrations"' : "`senly_migrations`"} where id = '${FORWARD_STEP_ID}'`,
	done: async (query) => !(await hasForwardMigrationRecord(query, dialect)),
});

const postgresAllProviderLabelsGone = async (
	query: QueryFn,
): Promise<boolean> => {
	for (const [from] of REVERSE_RENAMES) {
		if (await exists(query, postgresLabel(from))) return false;
	}
	return true;
};

const postgresStatements = (): StepStatement[] => [
	{
		sql: `do $$ begin if exists (select 1 from "ledger_entries" where "account"::text in (${quoted(REVERSE_RENAMES.map(([from]) => from))}) and ("provider" is null or "provider" <> '${EXISTING_PROVIDER}')) then raise exception 'Cannot reverse provider ledger accounts while non-${EXISTING_PROVIDER} provider rows exist'; end if; end $$`,
		done: postgresAllProviderLabelsGone,
	},
	{
		sql: `alter table "ledger_entries" drop constraint if exists "${PROVIDER_CHECK}"`,
		done: async (query: QueryFn) =>
			!(await exists(query, postgresConstraint(PROVIDER_CHECK))),
	},
	...REVERSE_RENAMES.map(([from, to]) => ({
		sql: `alter type "ledger_account" rename value '${from}' to '${to}'`,
		done: async (query: QueryFn) => !(await exists(query, postgresLabel(from))),
	})),
	clearForwardMigrationStatement("postgres"),
];

const mysqlStatements = (): StepStatement[] => [
	{
		sql: `alter table \`ledger_entries\` add constraint \`${REVERSE_GUARD_CHECK}\` check (\`account\` not in (${quoted(REVERSE_RENAMES.map(([from]) => from))}) or \`provider\` = '${EXISTING_PROVIDER}')`,
		done: async (query) =>
			(await exists(query, mysqlReversed)) ||
			(await exists(query, mysqlCheck(REVERSE_GUARD_CHECK))),
	},
	{
		sql: `alter table \`ledger_entries\` add column \`account_next\` enum(${quoted(REVERSE_ACCOUNTS)}) generated always as (case ${REVERSE_RENAMES.map(([from, to]) => `when \`provider\` = '${EXISTING_PROVIDER}' and \`account\` = '${from}' then '${to}'`).join(" ")} else cast(\`account\` as char) end) stored not null`,
		done: async (query) =>
			(await exists(query, mysqlReversed)) ||
			(await exists(query, mysqlColumn("account_next"))),
	},
	{
		sql: `alter table \`ledger_entries\` drop check \`${PROVIDER_CHECK}\``,
		done: async (query) => !(await exists(query, mysqlCheck(PROVIDER_CHECK))),
	},
	{
		sql: [
			"alter table `ledger_entries`",
			"drop index `ledger_entries_source_clearing_idx`,",
			"drop index `ledger_entries_source_b2c_utility_idx`,",
			"drop index `ledger_entries_account_idx`,",
			"drop column `senly_ledger_entries_source_clearing_idx`,",
			"drop column `senly_ledger_entries_source_b2c_utility_idx`,",
			`drop check \`${REVERSE_GUARD_CHECK}\`,`,
			"drop check `senly_enum_ledger_entries_account`,",
			"drop column `account`,",
			`change column \`account_next\` \`account\` enum(${quoted(REVERSE_ACCOUNTS)}) not null after \`entry_group_id\`,`,
			`add constraint \`senly_enum_ledger_entries_account\` check (\`account\` in (${quoted(REVERSE_ACCOUNTS)})),`,
			`add column ${mysqlMarker("ledger_entries_source_clearing_idx", "MPESA_CLEARING")},`,
			`add column ${mysqlMarker("ledger_entries_source_b2c_utility_idx", "MPESA_B2C_UTILITY")},`,
			"add index `ledger_entries_account_idx` (`account`, `created_at`),",
			"add unique index `ledger_entries_source_clearing_idx` (`source_type`, `source_id`, `senly_ledger_entries_source_clearing_idx`),",
			"add unique index `ledger_entries_source_b2c_utility_idx` (`source_type`, `source_id`, `senly_ledger_entries_source_b2c_utility_idx`)",
		].join(" "),
		done: (query) => exists(query, mysqlReversed),
	},
	clearForwardMigrationStatement("mysql"),
];

const postgresIndexesReversed =
	"select count(*) as total from pg_indexes where schemaname = current_schema() and ((indexname = 'ledger_entries_source_clearing_idx' and indexdef like '%MPESA_CLEARING%') or (indexname = 'ledger_entries_source_b2c_utility_idx' and indexdef like '%MPESA_B2C_UTILITY%'))";

const mysqlMarkersReversed =
	"select count(*) as total from information_schema.columns where table_schema = database() and table_name = 'ledger_entries' and ((column_name = 'senly_ledger_entries_source_clearing_idx' and generation_expression like '%MPESA_CLEARING%') or (column_name = 'senly_ledger_entries_source_b2c_utility_idx' and generation_expression like '%MPESA_B2C_UTILITY%'))";

export const reverseProviderLedgerAccounts: MigrationStep = {
	id: "reverse-provider-ledger-accounts",
	position: "before_diff",
	tables: ["ledger_entries"],
	statements: (dialect) =>
		dialect === "postgres" ? postgresStatements() : mysqlStatements(),
	isApplied: async (query, dialect) => {
		if (dialect === "postgres") {
			return (
				Number((await query(postgresIndexesReversed)).rows[0]?.total ?? 0) ===
					2 &&
				(await postgresAllProviderLabelsGone(query)) &&
				!(await exists(query, postgresConstraint(PROVIDER_CHECK))) &&
				!(await hasForwardMigrationRecord(query, "postgres"))
			);
		}
		return (
			Number((await query(mysqlMarkersReversed)).rows[0]?.total ?? 0) === 2 &&
			(await exists(query, mysqlReversed)) &&
			!(await exists(query, mysqlColumn("account_next"))) &&
			!(await exists(query, mysqlCheck(PROVIDER_CHECK))) &&
			!(await exists(query, mysqlCheck(REVERSE_GUARD_CHECK))) &&
			!(await hasForwardMigrationRecord(query, "mysql"))
		);
	},
};
