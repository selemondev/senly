import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const DISCOUNTS = "discounts";
const FIXTURE_CURRENCY = "KES";
const MYSQL_CURRENCY_DOMAIN_CHECK = "senly_domain_3edb0e6b";

const schemaOf = (dialect: SqlDialect): string =>
	dialect === "postgres" ? "current_schema()" : "database()";

const countOf = async (query: QueryFn, sql: string): Promise<number> =>
	Number((await query(sql)).rows[0]?.total ?? 0);

const hasAllColumns = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> =>
	(await countOf(
		query,
		`select count(*) as total from information_schema.columns where table_schema = ${schemaOf(dialect)} and table_name = '${DISCOUNTS}' and column_name in ('percent_off', 'amount_off', 'currency')`,
	)) === 3;

const percentageFilled = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> => {
	if (!(await hasAllColumns(query, dialect))) return false;
	const q = (name: string) =>
		dialect === "postgres" ? `"${name}"` : `\`${name}\``;
	return (
		(await countOf(
			query,
			`select count(*) as total from ${q(DISCOUNTS)} where ${q("type")} = 'PERCENTAGE' and (${q("percent_off")} is null or ((${q("minimum_amount")} > 0 or ${q("maximum_discount_amount")} > 0) and ${q("currency")} is null))`,
		)) === 0
	);
};

const fixedFilled = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> => {
	if (!(await hasAllColumns(query, dialect))) return false;
	const q = (name: string) =>
		dialect === "postgres" ? `"${name}"` : `\`${name}\``;
	return (
		(await countOf(
			query,
			`select count(*) as total from ${q(DISCOUNTS)} where ${q("type")} = 'FIXED_AMOUNT' and (${q("amount_off")} is null or ${q("currency")} is null)`,
		)) === 0
	);
};

const addColumnsStatement = (dialect: SqlDialect): StepStatement => ({
	sql:
		dialect === "postgres"
			? `alter table "${DISCOUNTS}" add column if not exists "percent_off" integer, add column if not exists "amount_off" bigint, add column if not exists "currency" varchar(3) collate pg_catalog.ucs_basic`
			: `alter table \`${DISCOUNTS}\` add column \`percent_off\` integer, add column \`amount_off\` bigint, add column \`currency\` varchar(3) character set utf8mb4 collate utf8mb4_0900_bin, add constraint \`${MYSQL_CURRENCY_DOMAIN_CHECK}\` check (\`currency\` is null or locate(char(0), \`currency\`) = 0)`,
	done: (query) => hasAllColumns(query, dialect),
});

const fillPercentageStatement = (dialect: SqlDialect): StepStatement => {
	const q = (name: string) =>
		dialect === "postgres" ? `"${name}"` : `\`${name}\``;
	return {
		sql: `update ${q(DISCOUNTS)} set ${q("percent_off")} = ${q("value")}, ${q("amount_off")} = null, ${q("currency")} = case when ${q("minimum_amount")} > 0 or ${q("maximum_discount_amount")} > 0 then '${FIXTURE_CURRENCY}' else null end where ${q("type")} = 'PERCENTAGE' and (${q("percent_off")} is null or ((${q("minimum_amount")} > 0 or ${q("maximum_discount_amount")} > 0) and ${q("currency")} is null))`,
		done: (query) => percentageFilled(query, dialect),
	};
};

const fillFixedStatement = (dialect: SqlDialect): StepStatement => {
	const q = (name: string) =>
		dialect === "postgres" ? `"${name}"` : `\`${name}\``;
	return {
		sql: `update ${q(DISCOUNTS)} set ${q("amount_off")} = ${q("value")}, ${q("percent_off")} = null, ${q("currency")} = '${FIXTURE_CURRENCY}' where ${q("type")} = 'FIXED_AMOUNT' and (${q("amount_off")} is null or ${q("currency")} is null)`,
		done: (query) => fixedFilled(query, dialect),
	};
};

const statementsFor = (dialect: SqlDialect): StepStatement[] => [
	addColumnsStatement(dialect),
	fillPercentageStatement(dialect),
	fillFixedStatement(dialect),
];

export const discountValueSplit: MigrationStep = {
	id: "2026-11-26-01-discount-value-split",
	position: "before_diff",
	tables: [DISCOUNTS],
	statements: statementsFor,
	isApplied: async (query, dialect) => {
		for (const statement of statementsFor(dialect)) {
			if (!(await statement.done?.(query))) return false;
		}
		return true;
	},
};
