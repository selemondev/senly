import { LedgerAccount, LedgerDirection } from "@senly/shared";

import { getAdapterOperations } from "@/core/db/hooks";
import {
	type LedgerBalanceReportResponse,
	type LedgerBalanceRequest,
	PUBLISHED_CURRENCY,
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
	return where;
};

export const readLedgerBalances = async (
	adapter: DBAdapter,
	query: LedgerBalanceRequest = {},
): Promise<LedgerBalance[]> => {
	const { countBy, sumBy } = getAdapterOperations(adapter);
	const range = rangeWhere(query);
	const balances: LedgerBalance[] = [];
	for (const { key } of await countBy("ledger_entries", "currency", range)) {
		const currency = String(key);
		const totals = async (direction: LedgerDirection) =>
			new Map(
				(
					await sumBy("ledger_entries", "account", "amount", [
						{ field: "currency", value: currency },
						{ field: "direction", value: direction },
						...range,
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
	const published = (await readLedgerBalances(adapter, query)).filter(
		(balance) => balance.currency === PUBLISHED_CURRENCY,
	);
	return {
		object: "ledger_balance_report",
		currency: PUBLISHED_CURRENCY,
		created_gte: query.created_gte ?? null,
		created_lt: query.created_lt ?? null,
		data: Object.values(LedgerAccount).map((account) => {
			const balance = published.find((row) => row.account === account);
			const debit = balance?.debit ?? 0;
			const credit = balance?.credit ?? 0;
			return {
				account: publishedLedgerAccount(account),
				debit,
				credit,
				net: credit - debit,
			};
		}),
	};
};
