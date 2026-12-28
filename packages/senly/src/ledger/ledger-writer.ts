import type {
	Currency,
	LedgerAccount,
	ProviderLedgerAccount,
} from "@senly/shared";
import { isCurrency, LedgerDirection } from "@senly/shared";
import { uuidv7 } from "uuidv7";

import { runWithTransaction } from "@/core/context";
import { getAdapterOperations } from "@/core/db/hooks";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import type { DbLedgerEntry } from "@/core/types/db/schema/db";

import { isChartAccount } from "./chart-of-accounts";
import {
	LedgerGroupInvalidError,
	LedgerGroupUnbalancedError,
} from "./ledger-error";

interface LegAmount {
	direction: LedgerDirection;
	amount: number;
	currency: Currency;
}

export type LedgerLeg =
	| (LegAmount & {
			account: Exclude<LedgerAccount, ProviderLedgerAccount>;
			provider?: never;
	  })
	| (LegAmount & { account: ProviderLedgerAccount; provider: string });

export interface LedgerGroup {
	entryGroupId?: string;
	sourceType: string;
	sourceId: string;
	transactionId?: string;
	description?: string;
	effectiveAt?: Date | null;
	createdAt?: Date | null;
	legs: LedgerLeg[];
}

const isPositiveInteger = (value: number): boolean =>
	Number.isSafeInteger(value) && value > 0;

export const postLedgerGroup = async (
	adapterOrTx: DBAdapter | DBTransactionAdapter,
	group: LedgerGroup,
): Promise<DbLedgerEntry[]> => {
	const { legs } = group;

	if (legs.length < 2) {
		throw new LedgerGroupInvalidError(
			"A ledger group must contain at least two legs.",
			{ sourceType: group.sourceType, sourceId: group.sourceId },
		);
	}

	const firstCurrency = legs[0]!.currency;
	if (!isCurrency(firstCurrency)) {
		throw new LedgerGroupInvalidError(
			"The ledger group must use a registered currency.",
			{ sourceType: group.sourceType, sourceId: group.sourceId },
		);
	}
	let debitTotal = 0n;
	let creditTotal = 0n;

	for (const leg of legs) {
		if (!isChartAccount(leg.account)) {
			throw new LedgerGroupInvalidError(
				"Every ledger leg must name an account in the chart of accounts.",
				{
					sourceType: group.sourceType,
					sourceId: group.sourceId,
					account: leg.account,
				},
			);
		}

		if (!isPositiveInteger(leg.amount)) {
			throw new LedgerGroupInvalidError(
				"Every ledger leg amount must be a positive safe integer in the smallest currency unit.",
				{
					sourceType: group.sourceType,
					sourceId: group.sourceId,
					account: leg.account,
					amount: leg.amount,
				},
			);
		}

		if (leg.currency !== firstCurrency) {
			throw new LedgerGroupInvalidError(
				"All legs in a ledger group must share the same currency.",
				{
					sourceType: group.sourceType,
					sourceId: group.sourceId,
					expectedCurrency: firstCurrency,
					foundCurrency: leg.currency,
				},
			);
		}

		if (leg.direction === LedgerDirection.DEBIT) {
			debitTotal += BigInt(leg.amount);
		} else {
			creditTotal += BigInt(leg.amount);
		}
	}

	if (
		debitTotal > Number.MAX_SAFE_INTEGER ||
		creditTotal > Number.MAX_SAFE_INTEGER
	) {
		throw new LedgerGroupInvalidError(
			"Ledger debit and credit totals must each fit in a safe integer of minor units.",
			{
				sourceType: group.sourceType,
				sourceId: group.sourceId,
				currency: firstCurrency,
			},
		);
	}

	if (debitTotal !== creditTotal) {
		throw new LedgerGroupUnbalancedError(
			"Ledger group debits and credits do not balance.",
			{
				sourceType: group.sourceType,
				sourceId: group.sourceId,
				debitTotal: Number(debitTotal),
				creditTotal: Number(creditTotal),
			},
		);
	}

	const entryGroupId = group.entryGroupId ?? uuidv7();
	const { create } = getAdapterOperations(adapterOrTx);

	const insertLegs = async () => {
		const inserted: DbLedgerEntry[] = [];
		for (const leg of legs) {
			const entry: Parameters<typeof create<"ledger_entries">>[1] = {
				entry_group_id: entryGroupId,
				account: leg.account,
				direction: leg.direction,
				amount: leg.amount,
				currency: leg.currency,
				source_type: group.sourceType,
				source_id: group.sourceId,
				transaction_id: group.transactionId ?? null,
				description: group.description ?? null,
				effective_at: group.effectiveAt ?? null,
				provider: leg.provider ?? null,
			};
			if (group.createdAt) {
				entry.created_at = group.createdAt;
			}
			inserted.push(await create("ledger_entries", entry));
		}
		return inserted;
	};

	return "transaction" in adapterOrTx
		? runWithTransaction(adapterOrTx, insertLegs, { requireTransaction: true })
		: insertLegs();
};
