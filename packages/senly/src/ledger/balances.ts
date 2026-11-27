import {
	type Currency,
	isCurrency,
	LedgerAccount,
	LedgerDirection,
	parseCurrency,
} from "@senly/shared";

import { getAdapterOperations } from "@/core/db/hooks";
import {
	type LedgerBalanceReportResponse,
	type LedgerBalanceRequest,
	publishedLedgerAccount,
} from "@/core/schemas";
import type { DBAdapter, Where } from "@/core/types/db/adapter";

export interface LedgerBalance {
	account: LedgerAccount;
	currency: string;
	debit: number;
	credit: number;
}

const rangeWhere = (query: LedgerBalanceRequest): Where[] => {
	const where: Where[] = [];
	if (query.created_gte !== undefined) {
		where.push({
			field: "created_at",
			value: new Date(query.created_gte * 1000),
			operator: "gte",
		});
	}
	if (query.created_lt !== undefined) {
		where.push({
			field: "created_at",
			value: new Date(query.created_lt * 1000),
			operator: "lt",
		});
	}
	if (query.currency !== undefined) {
		where.push({
			field: "currency",
			value: query.currency,
		});
	}
	return where;
};

export const readLedgerBalances = async (
	adapter: DBAdapter,
	query: LedgerBalanceRequest = {},
): Promise<LedgerBalance[]> => {
	const { countBy, sumBy } = getAdapterOperations(adapter);
	const range = rangeWhere(query);
	const rangeWithoutCurrency = range.filter(
		(clause) => clause.field !== "currency",
	);
	const currencies = (await countBy("ledger_entries", "currency", range))
		.map(({ key }) => String(key))
		.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
	const balances: LedgerBalance[] = [];
	for (const currency of currencies) {
		const totals = async (direction: LedgerDirection) =>
			new Map(
				(
					await sumBy("ledger_entries", "account", "amount", [
						{ field: "currency", value: currency },
						{ field: "direction", value: direction },
						...rangeWithoutCurrency,
					])
				).map(({ key: account, sum }) => [String(account), Number(sum)]),
			);
		const debits = await totals(LedgerDirection.DEBIT);
		const credits = await totals(LedgerDirection.CREDIT);
		for (const account of Object.values(LedgerAccount)) {
			balances.push({
				account,
				currency,
				debit: debits.get(account) ?? 0,
				credit: credits.get(account) ?? 0,
			});
		}
	}
	return balances;
};

export const buildLedgerBalances = async (
	adapter: DBAdapter,
	query: LedgerBalanceRequest,
): Promise<LedgerBalanceReportResponse> => {
	const rows = (await readLedgerBalances(adapter, query)).filter((balance) =>
		isCurrency(balance.currency),
	);
	const currencies: Currency[] =
		query.currency !== undefined
			? [query.currency]
			: [
					...new Set(rows.map((balance) => parseCurrency(balance.currency))),
				].sort();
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
