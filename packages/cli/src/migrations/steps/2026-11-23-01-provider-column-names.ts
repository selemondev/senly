import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const CALLBACKS = "provider_callbacks";

const RENAMES = [
	{
		table: "payment_receipts",
		from: "payment_provider",
		to: "provider",
		checks: ["senly_domain_b41ec3b0", "senly_domain_210396f1"],
	},
	{
		table: "payouts",
		from: "payment_provider",
		to: "provider",
		checks: ["senly_domain_1043d82f", "senly_domain_07c8919e"],
	},
	{
		table: "refunds",
		from: "payment_provider",
		to: "provider",
		checks: ["senly_domain_92efecd3", "senly_domain_09d5b17a"],
	},
	{
		table: "transactions",
		from: "payment_provider",
		to: "provider",
		checks: ["senly_domain_891b2a8f", "senly_domain_bf3a81be"],
	},
	{
		table: CALLBACKS,
		from: "result_code",
		to: "provider_code",
		checks: ["senly_domain_b642c035", "senly_domain_651add8d"],
	},
] as const;

const KIND_TYPE = "provider_callback_kind";
const KIND_ENUM_CHECK = "senly_enum_provider_callbacks_kind";
const KIND_DOMAIN_CHECK = "senly_domain_bb4b30cc";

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

const kindIsString = (query: QueryFn, dialect: SqlDialect): Promise<boolean> =>
	exists(
		query,
		`select count(*) as total from information_schema.columns where table_schema = ${schemaOf(dialect)} and table_name = '${CALLBACKS}' and column_name = 'kind' and data_type in ('character varying', 'varchar')`,
	);

const kindTypeDropped = async (query: QueryFn): Promise<boolean> =>
	!(await exists(
		query,
		`select count(*) as total from pg_type where typname = '${KIND_TYPE}' and typnamespace = to_regnamespace(current_schema())::oid`,
	));

const domainCheck = (name: string, column: string): string =>
	`add constraint \`${name}\` check (\`${column}\` is null or locate(char(0), \`${column}\`) = 0)`;

const renameStatements = (dialect: SqlDialect): StepStatement[] =>
	RENAMES.map(({ table, from, to, checks: [oldCheck, newCheck] }) => ({
		sql:
			dialect === "postgres"
				? `alter table "${table}" rename column "${from}" to "${to}"`
				: `alter table \`${table}\` drop check \`${oldCheck}\`, rename column \`${from}\` to \`${to}\`, ${domainCheck(newCheck, to)}`,
		done: (query) => columnExists(query, dialect, table, to),
	}));

const kindStatements = (dialect: SqlDialect): StepStatement[] =>
	dialect === "postgres"
		? [
				{
					sql: `alter table "${CALLBACKS}" alter column "kind" drop default, alter column "kind" type varchar(50) collate pg_catalog.ucs_basic using "kind"::text, alter column "kind" set default 'unknown'`,
					done: (query) => kindIsString(query, dialect),
				},
				{
					sql: `drop type if exists "${KIND_TYPE}"`,
					done: kindTypeDropped,
				},
			]
		: [
				{
					sql: `alter table \`${CALLBACKS}\` drop check \`${KIND_ENUM_CHECK}\`, modify column \`kind\` varchar(50) character set utf8mb4 collate utf8mb4_0900_bin not null default 'unknown', ${domainCheck(KIND_DOMAIN_CHECK, "kind")}`,
					done: (query) => kindIsString(query, dialect),
				},
			];

const statementsFor = (dialect: SqlDialect): StepStatement[] => [
	...renameStatements(dialect),
	...kindStatements(dialect),
];

export const providerColumnNames: MigrationStep = {
	id: "2026-11-23-01-provider-column-names",
	position: "before_diff",
	tables: RENAMES.map(({ table }) => table),
	statements: statementsFor,
	isApplied: async (query, dialect) => {
		for (const statement of statementsFor(dialect)) {
			if (!(await statement.done?.(query))) return false;
		}
		return true;
	},
};
