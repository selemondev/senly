/**
 * Read side of the append-only ledger: runs CONSERVATION (I1) and INTEGER-MONEY (I5)
 * over every posted leg. Performs no writes; a violation is an alert, never an
 * auto-correction.
 *
 * A windowed variant MUST window by complete `entry_group_id` sets, or it would
 * split a balanced group and report a false imbalance.
 */

import { getAdapterOperations } from "@/core/db/hooks";
import type { LedgerLeg, Violation } from "@/core/invariants";
import {
	checkInvariants,
	conservation,
	integerMoney,
	taxLiability,
} from "@/core/invariants";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";

/** Read every posted ledger leg, projected onto the invariant module's LedgerLeg. */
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

/**
 * Run I1 + I5 over the whole ledger; returns the violations found (empty = balanced
 * and integer-clean).
 */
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
