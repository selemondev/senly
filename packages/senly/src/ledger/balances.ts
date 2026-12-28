import { type Currency, LedgerAccount, LedgerDirection } from "@senly/shared";

import { getAdapterOperations } from "@/core/db/hooks";
import { joinSql, rawSql, sqlQuery } from "@/core/db/sql-query";
import { formatSqlTimestamp } from "@/core/ledger/ledger-reconciliation";
import {
	type LedgerBalanceReportResponse,
	type LedgerBalanceRequest,
	publishedLedgerAccount,
} from "@/core/schemas";
import type { DBAdapter } from "@/core/types/db/adapter";
import { exactInteger } from "@/core/utils/exact-integer";
import type { ApiVersion } from "@/core/utils/version";

import { ledgerCurrency } from "./ledger-currency";

export interface LedgerBalance {
	account: LedgerAccount;
	currency: Currency;
	debit: number;
	credit: number;
}

export const readLedgerBalances = async (
	adapter: DBAdapter,
	query: LedgerBalanceRequest = {},
	version?: ApiVersion,
): Promise<LedgerBalance[]> => {
	const rows = await getAdapterOperations(adapter).selectRows((dialect) => {
		const conditions = [
			...(query.created_gte === undefined
				? []
				: [
						sqlQuery`created_at >= ${formatSqlTimestamp(new Date(query.created_gte * 1000), dialect)}`,
					]),
			...(query.created_lt === undefined
				? []
				: [
						sqlQuery`created_at < ${formatSqlTimestamp(new Date(query.created_lt * 1000), dialect)}`,
					]),
			...(query.currency === undefined
				? []
				: [sqlQuery`currency = ${query.currency}`]),
		];
		const where =
			conditions.length === 0
				? rawSql("")
				: sqlQuery` WHERE ${joinSql(conditions, " AND ")}`;
		return sqlQuery`SELECT currency, account, direction, SUM(amount) AS total FROM ledger_entries${where} GROUP BY currency, account, direction`;
	});
	const totals = new Map<string, number>();
	for (const row of rows) {
		totals.set(
			`${String(row.currency)}:${String(row.account)}:${String(row.direction)}`,
			exactInteger(row.total),
		);
	}
	const currencies = [...new Set(rows.map((row) => String(row.currency)))]
		.map((code) => ledgerCurrency(code, version))
		.sort();
	return currencies.flatMap((currency) =>
		Object.values(LedgerAccount).map((account) => ({
			account,
			currency,
			debit: totals.get(`${currency}:${account}:${LedgerDirection.DEBIT}`) ?? 0,
			credit:
				totals.get(`${currency}:${account}:${LedgerDirection.CREDIT}`) ?? 0,
		})),
	);
};

export const buildLedgerBalances = async (
	adapter: DBAdapter,
	query: LedgerBalanceRequest,
	version?: ApiVersion,
): Promise<LedgerBalanceReportResponse> => {
	const rows = await readLedgerBalances(adapter, query, version);
	const currencies =
		query.currency !== undefined
			? [query.currency]
			: [...new Set(rows.map((balance) => balance.currency))];
	const byCurrencyAccount = new Map(
		rows.map((balance) => [`${balance.currency}:${balance.account}`, balance]),
	);
	return {
		object: "ledger_balance_report",
		created_gte: query.created_gte ?? null,
		created_lt: query.created_lt ?? null,
		data: currencies.flatMap((currency) =>
			Object.values(LedgerAccount).map((account) => {
				const balance = byCurrencyAccount.get(`${currency}:${account}`);
				const debit = balance?.debit ?? 0;
				const credit = balance?.credit ?? 0;
				return {
					account: publishedLedgerAccount(account),
					currency,
					debit,
					credit,
					net: credit - debit,
				};
			}),
		),
	};
};
