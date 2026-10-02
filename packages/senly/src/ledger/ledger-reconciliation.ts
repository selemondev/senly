// Read only: a violation is an alert, never an auto-correction. A windowed variant must
// window by whole `entry_group_id` sets, or it reports false imbalances.

import { getAdapterOperations } from "@/core/db/hooks";
import type { LedgerLeg, Violation } from "@/core/invariants";
import {
	checkInvariants,
	conservation,
	integerMoney,
	taxLiability,
} from "@/core/invariants";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";

export const readLedgerLegs = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<LedgerLeg[]> => {
	const { findMany } = getAdapterOperations(adapter);
	const rows = await findMany("ledger_entries");
	return rows.map((row) => ({
		entryGroupId: row.entryGroupId,
		account: row.account,
		direction: row.direction as LedgerLeg["direction"],
		amount: row.amount,
		currency: row.currency,
		sourceType: row.sourceType,
		sourceId: row.sourceId,
	}));
};

export const checkLedgerConservation = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<Violation[]> => {
	const ledgerLegs = await readLedgerLegs(adapter);
	return checkInvariants({ ledgerLegs }, [
		conservation,
		integerMoney,
		taxLiability,
	]);
};
