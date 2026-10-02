import type { LedgerAccount } from "@senly/shared";
import { Currency, LedgerDirection } from "@senly/shared";
import { uuidv7 } from "uuidv7";

import { getAdapterOperations } from "@/core/db/hooks";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import type { DbLedgerEntry } from "@/core/types/db/schema/db";

import {
	LedgerGroupInvalidError,
	LedgerGroupUnbalancedError,
} from "./ledger-error";

export interface LedgerLeg {
	account: LedgerAccount;
	direction: LedgerDirection;
	/** Positive integer in the smallest currency unit (KES minor units). */
	amount: number;
	currency?: Currency;
}

/** The legs must balance: sum(DEBIT) === sum(CREDIT). */
export interface LedgerGroup {
	/** Generated (uuid v7) when omitted. */
	entryGroupId?: string;
	sourceType: string;
	sourceId: string;
	transactionId?: string;
	description?: string;
	legs: LedgerLeg[];
}

const isPositiveInteger = (value: number): boolean =>
	Number.isInteger(value) && value > 0;

/** Runs inside the caller's transaction and writes nothing unless every check passes. */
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

	const firstCurrency = legs[0]!.currency ?? Currency.KES;
	let debitTotal = 0;
	let creditTotal = 0;

	for (const leg of legs) {
		if (!isPositiveInteger(leg.amount)) {
			throw new LedgerGroupInvalidError(
				"Every ledger leg amount must be a positive integer in the smallest currency unit.",
				{
					sourceType: group.sourceType,
					sourceId: group.sourceId,
					account: leg.account,
					amount: leg.amount,
				},
			);
		}

		const legCurrency = leg.currency ?? Currency.KES;
		if (legCurrency !== firstCurrency) {
			throw new LedgerGroupInvalidError(
				"All legs in a ledger group must share the same currency.",
				{
					sourceType: group.sourceType,
					sourceId: group.sourceId,
					expectedCurrency: firstCurrency,
					foundCurrency: legCurrency,
				},
			);
		}

		if (leg.direction === LedgerDirection.DEBIT) {
			debitTotal += leg.amount;
		} else {
			creditTotal += leg.amount;
		}
	}

	if (debitTotal !== creditTotal) {
		throw new LedgerGroupUnbalancedError(
			"Ledger group debits and credits do not balance.",
			{
				sourceType: group.sourceType,
				sourceId: group.sourceId,
				debitTotal,
				creditTotal,
			},
		);
	}

	const entryGroupId = group.entryGroupId ?? uuidv7();
	const { create } = getAdapterOperations(adapterOrTx);

	const inserted: DbLedgerEntry[] = [];
	for (const leg of legs) {
		const row = await create("ledger_entries", {
			entry_group_id: entryGroupId,
			account: leg.account,
			direction: leg.direction,
			amount: leg.amount,
			currency: leg.currency ?? firstCurrency,
			source_type: group.sourceType,
			source_id: group.sourceId,
			transaction_id: group.transactionId ?? null,
			description: group.description ?? null,
		});
		inserted.push(row);
	}

	return inserted;
};
