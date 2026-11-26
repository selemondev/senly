import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const BASE_CURRENCY = "KES";

const countOf = async (query: QueryFn, sql: string): Promise<number> =>
	Number((await query(sql)).rows[0]?.total ?? 0);

const customerBalancesFilled = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> =>
	(await countOf(
		query,
		dialect === "postgres"
			? `select count(*) as total from "customers" c left join "customer_balances" cb on cb."customer_id" = c."id" and cb."currency" = '${BASE_CURRENCY}' where cb."customer_id" is null`
			: `select count(*) as total from \`customers\` c left join \`customer_balances\` cb on cb.\`customer_id\` = c.\`id\` and cb.\`currency\` = '${BASE_CURRENCY}' where cb.\`customer_id\` is null`,
	)) === 0;

const policyLimitsFilled = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> =>
	(await countOf(
		query,
		dialect === "postgres"
			? `select count(*) as total from "agent_authorization_policies" p left join "agent_authorization_policy_limits" l on l."policy_id" = p."id" and l."currency" = '${BASE_CURRENCY}' where l."policy_id" is null`
			: `select count(*) as total from \`agent_authorization_policies\` p left join \`agent_authorization_policy_limits\` l on l.\`policy_id\` = p.\`id\` and l.\`currency\` = '${BASE_CURRENCY}' where l.\`policy_id\` is null`,
	)) === 0;

const statementsFor = (dialect: SqlDialect): StepStatement[] => [
	{
		sql:
			dialect === "postgres"
				? `insert into "customer_balances" ("customer_id", "currency", "balance") select "id", '${BASE_CURRENCY}', "balance" from "customers" on conflict ("customer_id", "currency") do nothing`
				: `insert into \`customer_balances\` (\`customer_id\`, \`currency\`, \`balance\`) select \`id\`, '${BASE_CURRENCY}', \`balance\` from \`customers\` on duplicate key update \`currency\` = \`customer_balances\`.\`currency\``,
		done: (query) => customerBalancesFilled(query, dialect),
	},
	{
		sql:
			dialect === "postgres"
				? `insert into "agent_authorization_policy_limits" ("policy_id", "currency", "max_amount") select "id", '${BASE_CURRENCY}', "max_amount" from "agent_authorization_policies" on conflict ("policy_id", "currency") do nothing`
				: `insert into \`agent_authorization_policy_limits\` (\`policy_id\`, \`currency\`, \`max_amount\`) select \`id\`, '${BASE_CURRENCY}', \`max_amount\` from \`agent_authorization_policies\` on duplicate key update \`currency\` = \`agent_authorization_policy_limits\`.\`currency\``,
		done: (query) => policyLimitsFilled(query, dialect),
	},
];

export const perCurrencyBalances: MigrationStep = {
	id: "2026-11-25-03-per-currency-balances",
	position: "after_diff",
	tables: [
		"customers",
		"customer_balances",
		"agent_authorization_policies",
		"agent_authorization_policy_limits",
	],
	statements: statementsFor,
	isApplied: async (query, dialect) =>
		(await customerBalancesFilled(query, dialect)) &&
		(await policyLimitsFilled(query, dialect)),
};
