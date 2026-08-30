import type { TransactionStatus } from "@senly/shared";

/**
 * The classes of drift reconciliation can find between provider state, our
 * database, and the expected (ledger) state. `RECONCILED` means the three views
 * agree — it is the non-discrepancy outcome, kept in the same enum so callers
 * handle one exhaustive result type.
 */
export enum DiscrepancyKind {
	/** Provider, database, and expected state agree. No action. */
	RECONCILED = "RECONCILED",
	/** Provider reports a completed movement we have no local record of. */
	MISSING_LOCAL = "MISSING_LOCAL",
	/** We hold a local record the provider has no (or no terminal) record of. */
	MISSING_REMOTE = "MISSING_REMOTE",
	/** Provider and local amounts differ for the same reference. */
	AMOUNT_MISMATCH = "AMOUNT_MISMATCH",
	/** Provider and local terminal states disagree (e.g. paid vs failed). */
	STATE_MISMATCH = "STATE_MISMATCH",
	/** More than one local record maps to a single provider reference. */
	DUPLICATE_LOCAL = "DUPLICATE_LOCAL",
}

/**
 * How a discrepancy may be repaired. Money-unsafe cases resolve to `QUARANTINE`
 * and are never auto-corrected — they are surfaced for human investigation.
 */
export enum RepairStrategy {
	/** Nothing to do. */
	NONE = "NONE",
	/** Create the missing local record from authoritative provider data. */
	BACKFILL_FROM_PROVIDER = "BACKFILL_FROM_PROVIDER",
	/** Re-query the provider's Transaction Status to converge a pending record. */
	REQUERY_STATUS = "REQUERY_STATUS",
	/** Expire a local record the provider never acknowledged within the window. */
	EXPIRE_STALE = "EXPIRE_STALE",
	/** Collapse duplicate local records to one (requires care; not auto). */
	DEDUPE = "DEDUPE",
	/** Park for human review — never silently auto-correct money. */
	QUARANTINE = "QUARANTINE",
}

/** A provider's authoritative view of a single transaction. */
export interface ProviderTransactionView {
	providerReference: string;
	status: TransactionStatus;
	/** Amount in minor units. */
	amount: number;
}

/** Our local view of a transaction (a `transactions` / `payment_receipts` row). */
export interface LocalTransactionView {
	id: string;
	providerReference: string | null;
	status: TransactionStatus;
	/** Amount in minor units. */
	amount: number;
	/** Age of the local record in ms (used to detect stale pending records). */
	ageMs?: number;
}

/** Inputs to reconcile a single provider reference. */
export interface ReconciliationInput {
	/** Provider's view, or `null` when the provider has no record of it. */
	provider: ProviderTransactionView | null;
	/** Local rows mapping to this reference (0 = none, >1 = duplicate). */
	locals: LocalTransactionView[];
	/** How long a pending local record may sit before it is considered stale. */
	staleThresholdMs?: number;
}

/** The classified outcome of reconciling one reference. */
export interface Discrepancy {
	kind: DiscrepancyKind;
	repair: RepairStrategy;
	/** Whether the repair is safe to apply automatically and idempotently. */
	autoRepairable: boolean;
	providerReference: string | null;
	/** Local record ids involved (for audit + repair targeting). */
	localIds: string[];
	detail: string;
}
