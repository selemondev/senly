import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepWrite } from "../step";

const ATTEMPTS = "payment_attempts";
const RECEIPTS = "payment_receipts";
const PINS = "provider_network_accounts";
const INTENTS = "payment_intents";
const RECEIVER_ACCOUNT_LENGTH = 50;

const quote = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const pinnedRow = (
	dialect: SqlDialect,
	alias: string,
	empty: string,
): string => {
	const q = (name: string) => quote(dialect, name);
	return [
		empty,
		`p.${q("provider")} = ${alias}.${q("provider")}`,
		`p.${q("network")} = ${alias}.${q("network")}`,
		`p.${q("account")} <> ''`,
		`${alias}.${q("created_at")} >= p.${q("accepted_at")}`,
		`not exists (select 1 from ${q(INTENTS)} i where i.${q("id")} = ${alias}.${q("payment_intent_id")} and i.${q("test_clock_id")} is not null)`,
	].join(" and ");
};

const emptyAttempt = (dialect: SqlDialect): string =>
	pinnedRow(dialect, "a", `a.${quote(dialect, "account")} = ''`);

const emptyReceipt = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	return `${pinnedRow(dialect, "r", `(r.${q("receiver_account_id")} = '' or r.${q("account")} = '')`)} and char_length(p.${q("account")}) <= ${RECEIVER_ACCOUNT_LENGTH}`;
};

const count = async (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
	alias: string,
	where: string,
): Promise<number> =>
	Number(
		(
			await query(
				`select count(*) as total from ${quote(dialect, table)} ${alias} join ${quote(dialect, PINS)} p on ${where}`,
			)
		).rows[0]?.total ?? 0,
	);

const unpinnedAttempts = (query: QueryFn, dialect: SqlDialect) =>
	count(query, dialect, ATTEMPTS, "a", emptyAttempt(dialect));

const unpinnedReceipts = (query: QueryFn, dialect: SqlDialect) =>
	count(query, dialect, RECEIPTS, "r", emptyReceipt(dialect));

const attemptSql = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	return dialect === "postgres"
		? `update ${q(ATTEMPTS)} as a set ${q("account")} = p.${q("account")} from ${q(PINS)} p where ${emptyAttempt(dialect)}`
		: `update ${q(ATTEMPTS)} a join ${q(PINS)} p on ${emptyAttempt(dialect)} set a.${q("account")} = p.${q("account")}`;
};

const receiptSql = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	const target = dialect === "postgres" ? "" : "r.";
	const fill = (column: string) =>
		`${target}${q(column)} = case when r.${q(column)} = '' then p.${q("account")} else r.${q(column)} end`;
	const assignments = `${fill("receiver_account_id")}, ${fill("account")}`;
	return dialect === "postgres"
		? `update ${q(RECEIPTS)} as r set ${assignments} from ${q(PINS)} p where ${emptyReceipt(dialect)}`
		: `update ${q(RECEIPTS)} r join ${q(PINS)} p on ${emptyReceipt(dialect)} set ${assignments}`;
};

const writesFor = (dialect: SqlDialect): StepWrite[] => [
	{
		done: async (query) => (await unpinnedAttempts(query, dialect)) === 0,
		run: async (query) => {
			await query(attemptSql(dialect));
		},
	},
	{
		done: async (query) => (await unpinnedReceipts(query, dialect)) === 0,
		run: async (query) => {
			await query(receiptSql(dialect));
		},
	},
];

export const attemptReceivingAccounts: MigrationStep = {
	id: "2026-11-28-03-attempt-receiving-accounts",
	position: "after_diff",
	tables: [ATTEMPTS, RECEIPTS, PINS, INTENTS],
	statements: () => [],
	writes: writesFor,
	isApplied: async (query, dialect) =>
		(await unpinnedAttempts(query, dialect)) === 0 &&
		(await unpinnedReceipts(query, dialect)) === 0,
};
