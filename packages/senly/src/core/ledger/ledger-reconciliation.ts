/**
 * Ledger conservation reconciliation (Phase 0 roadmap R4 / Phase 5 finding F3).
 *
 * The ledger is append-only and the *writer* (`postLedgerGroup`) guards every group
 * at write time (debits == credits, one currency, positive-integer legs). But nothing
 * verified the ledger IN AGGREGATE — it was write-only, never read back — so a group
 * that ever slipped through (a future bug, a manual DB edit, a partial write) would go
 * undetected. This is the read side: it loads the ledger and runs the shared
 * CONSERVATION (I1) and INTEGER-MONEY (I5) invariants over it.
 *
 * Pure over the data it reads: it performs no writes and never repairs. It is the body
 * of a periodic reconciliation job and a support/audit entry point; a violation is an
 * alert, never an auto-correction (money-unsafe drift is quarantined for humans).
 *
 * Scale note: `readLedgerLegs` reads the full ledger. A windowed variant MUST window by
 * complete `entry_group_id` sets (never by row/time alone), or it would split a balanced
 * group and report a false imbalance. Left unwindowed here — correct and adequate for a
 * single-merchant deployment; windowing-by-group is a documented follow-up, not invented now.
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
 * Run the aggregate ledger invariants (I1 CONSERVATION + I5 INTEGER MONEY) over the
 * whole ledger. Returns the list of violations found (empty = the ledger is balanced
 * and integer-clean across every entry group). This is the periodic reconciliation
 * check the write-only ledger never had.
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
