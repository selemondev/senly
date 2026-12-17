import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement, StepWindow } from "../step";

const RECEIPTS = "payment_receipts";
const ALLOCATIONS = "payment_receipt_allocations";
const ATTEMPTS = "payment_attempts";

const quote = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const countOf = async (
	query: QueryFn,
	sql: string,
	params: unknown[] = [],
): Promise<number> => Number((await query(sql, params)).rows[0]?.total ?? 0);

const rangeWhere = (dialect: SqlDialect, alias: string): string =>
	dialect === "postgres"
		? `${alias}."id" > $1 and ${alias}."id" <= $2`
		: `${alias}.\`id\` > ? and ${alias}.\`id\` <= ?`;

const missingSettledFields = (
	query: QueryFn,
	dialect: SqlDialect,
	window: StepWindow | null,
): Promise<number> => {
	const q = (name: string) => quote(dialect, name);
	const range = window === null ? "" : ` and ${rangeWhere(dialect, "r")}`;
	const params = window === null ? [] : [window.after, window.upTo];
	return countOf(
		query,
		`select count(*) as total from ${q(RECEIPTS)} r where r.${q("status")} = 'SETTLED' and (r.${q("settled_amount")} is null or r.${q("settled_currency")} is null)${range}`,
		params,
	);
};

const missingAllocations = (
	query: QueryFn,
	dialect: SqlDialect,
	window: StepWindow | null,
): Promise<number> => {
	const q = (name: string) => quote(dialect, name);
	const range = window === null ? "" : ` and ${rangeWhere(dialect, "r")}`;
	const params = window === null ? [] : [window.after, window.upTo];
	return countOf(
		query,
		`select count(*) as total from ${q(RECEIPTS)} r where r.${q("status")} = 'SETTLED' and r.${q("payment_intent_id")} is not null${range} and not exists (select 1 from ${q(ALLOCATIONS)} a where a.${q("receipt_id")} = r.${q("id")} and a.${q("payment_intent_id")} = r.${q("payment_intent_id")})`,
		params,
	);
};

const backfillSettledFieldsSql = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	return `update ${q(RECEIPTS)} as r set ${q("settled_amount")} = r.${q("amount")}, ${q("settled_currency")} = r.${q("currency")} where r.${q("status")} = 'SETTLED' and (r.${q("settled_amount")} is null or r.${q("settled_currency")} is null) and ${rangeWhere(dialect, "r")}`;
};

const backfillAllocationsSql = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	const attemptSubquery = `(select pa.${q("id")} from ${q(ATTEMPTS)} pa where pa.${q("payment_intent_id")} = r.${q("payment_intent_id")} order by case when pa.${q("receipt_id")} = r.${q("id")} then 0 when pa.${q("status")} = 'SUCCEEDED' then 1 when pa.${q("status")} = 'SUCCEEDED_LATE' then 2 else 3 end, pa.${q("created_at")} desc, pa.${q("id")} desc limit 1)`;
	return `insert into ${q(ALLOCATIONS)} (${q("id")}, ${q("receipt_id")}, ${q("payment_intent_id")}, ${q("attempt_id")}, ${q("amount")}, ${q("currency")}, ${q("created_at")}) select r.${q("id")}, r.${q("id")}, r.${q("payment_intent_id")}, ${attemptSubquery}, coalesce(r.${q("settled_amount")}, r.${q("amount")}), coalesce(r.${q("settled_currency")}, r.${q("currency")}), coalesce(r.${q("settled_at")}, r.${q("updated_at")}, r.${q("created_at")}) from ${q(RECEIPTS)} r where r.${q("status")} = 'SETTLED' and r.${q("payment_intent_id")} is not null and ${rangeWhere(dialect, "r")} and not exists (select 1 from ${q(ALLOCATIONS)} a where a.${q("receipt_id")} = r.${q("id")} and a.${q("payment_intent_id")} = r.${q("payment_intent_id")})`;
};

const statementsFor = (
	dialect: SqlDialect,
	window: StepWindow | null,
): StepStatement[] => {
	if (window === null) return [];
	const params = [window.after, window.upTo];
	return [
		{
			sql: backfillSettledFieldsSql(dialect),
			params,
			done: async (query) =>
				(await missingSettledFields(query, dialect, window)) === 0,
		},
		{
			sql: backfillAllocationsSql(dialect),
			params,
			done: async (query) =>
				(await missingAllocations(query, dialect, window)) === 0,
		},
	];
};

export const paymentReceiptAllocationsBackfill: MigrationStep = {
	id: "2026-11-26-03-payment-receipt-allocations",
	position: "after_diff",
	tables: [RECEIPTS, ALLOCATIONS, ATTEMPTS],
	window: { table: RECEIPTS, size: 1000 },
	statements: statementsFor,
	isApplied: async (query, dialect) =>
		(await missingSettledFields(query, dialect, null)) === 0 &&
		(await missingAllocations(query, dialect, null)) === 0,
};
