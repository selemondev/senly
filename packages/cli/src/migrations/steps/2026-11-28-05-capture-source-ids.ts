import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepWrite } from "../step";

const TABLE = "ledger_entries";
const NEXT = "source_id_next";
const PREFIXED_LENGTH = 39;
const MYSQL_SOURCE_CHECK = "senly_domain_71a62901";

const quote = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const prefixed = (dialect: SqlDialect, alias = ""): string => {
	const q = (name: string) => `${alias}${quote(dialect, name)}`;
	return `${q("source_type")} = 'payment_intent' and ${q("source_id")} like 'pi!_%' escape '!' and char_length(${q("source_id")}) = ${PREFIXED_LENGTH}`;
};

const notIn = (dialect: SqlDialect, held: readonly string[]): string =>
	held.length === 0
		? ""
		: ` and ${quote(dialect, "source_id")} not in (${held.map((value) => `'${value.replaceAll("'", "''")}'`).join(", ")})`;

const heldForReview = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<string[]> => {
	const q = (name: string) => quote(dialect, name);
	const account = `p.${q("account")}${dialect === "postgres" ? "::text" : ""}`;
	const { rows } = await query(
		`select distinct p.${q("source_id")} as source_id from ${q(TABLE)} p join ${q(TABLE)} c on c.${q("source_type")} = p.${q("source_type")} and c.${q("account")} = p.${q("account")} and c.${q("source_id")} = substr(p.${q("source_id")}, 4) where ${prefixed(dialect, "p.")} and ${account} in ('PROVIDER_CLEARING', 'PROVIDER_PAYOUT_FLOAT')`,
	);
	return rows.map((row) => String(row.source_id));
};

const pending = async (query: QueryFn, dialect: SqlDialect): Promise<number> =>
	Number(
		(
			await query(
				`select count(*) as total from ${quote(dialect, TABLE)} where ${prefixed(dialect)}${notIn(dialect, await heldForReview(query, dialect))}`,
			)
		).rows[0]?.total ?? 0,
	);

const hasNext = async (query: QueryFn, dialect: SqlDialect): Promise<boolean> =>
	Number(
		(
			await query(
				`select count(*) as total from information_schema.columns where table_schema = ${dialect === "postgres" ? "current_schema()" : "database()"} and table_name = '${TABLE}' and column_name = '${NEXT}'`,
			)
		).rows[0]?.total ?? 0,
	) > 0;

const columnType = (dialect: SqlDialect): string =>
	dialect === "postgres"
		? "varchar(255) collate pg_catalog.ucs_basic"
		: "varchar(255) character set utf8mb4 collate utf8mb4_0900_bin";

const addNextSql = (dialect: SqlDialect, held: readonly string[]): string => {
	const q = (name: string) => quote(dialect, name);
	return `alter table ${q(TABLE)} add column ${q(NEXT)} ${columnType(dialect)} generated always as (case when ${prefixed(dialect)}${notIn(dialect, held)} then substr(${q("source_id")}, 4) else ${q("source_id")} end) stored`;
};

const postgresSwap = [
	"do $$ begin",
	`alter table "${TABLE}" alter column "${NEXT}" drop expression;`,
	`alter table "${TABLE}" alter column "${NEXT}" set not null;`,
	`alter table "${TABLE}" drop column "source_id";`,
	`alter table "${TABLE}" rename column "${NEXT}" to "source_id";`,
	`create index "ledger_entries_source_idx" on "${TABLE}" ("source_type", "source_id");`,
	`create unique index "ledger_entries_source_clearing_idx" on "${TABLE}" ("source_type", "source_id") where "account" = 'PROVIDER_CLEARING';`,
	`create unique index "ledger_entries_source_b2c_utility_idx" on "${TABLE}" ("source_type", "source_id") where "account" = 'PROVIDER_PAYOUT_FLOAT';`,
	"end $$",
].join(" ");

const mysqlSwap = [
	`alter table \`${TABLE}\``,
	"drop index `ledger_entries_source_clearing_idx`,",
	"drop index `ledger_entries_source_b2c_utility_idx`,",
	"drop index `ledger_entries_source_idx`,",
	`drop check \`${MYSQL_SOURCE_CHECK}\`,`,
	"drop column `source_id`,",
	`change column \`${NEXT}\` \`source_id\` ${columnType("mysql")} not null after \`source_type\`,`,
	`add constraint \`${MYSQL_SOURCE_CHECK}\` check ((\`source_id\` is null) or (locate(char(0), \`source_id\`) = 0)),`,
	"add index `ledger_entries_source_idx` (`source_type`, `source_id`),",
	"add unique index `ledger_entries_source_clearing_idx` (`source_type`, `source_id`, `senly_ledger_entries_source_clearing_idx`),",
	"add unique index `ledger_entries_source_b2c_utility_idx` (`source_type`, `source_id`, `senly_ledger_entries_source_b2c_utility_idx`)",
].join(" ");

const writesFor = (dialect: SqlDialect): StepWrite[] => [
	{
		done: async (query) =>
			(await hasNext(query, dialect)) || (await pending(query, dialect)) === 0,
		run: async (query) => {
			await query(addNextSql(dialect, await heldForReview(query, dialect)));
		},
	},
	{
		done: async (query) => !(await hasNext(query, dialect)),
		run: async (query) => {
			await query(dialect === "postgres" ? postgresSwap : mysqlSwap);
		},
	},
];

export const captureSourceIds: MigrationStep = {
	id: "2026-11-28-05-capture-source-ids",
	position: "before_diff",
	tables: [TABLE],
	statements: () => [],
	writes: writesFor,
	isApplied: async (query, dialect) =>
		!(await hasNext(query, dialect)) && (await pending(query, dialect)) === 0,
};
