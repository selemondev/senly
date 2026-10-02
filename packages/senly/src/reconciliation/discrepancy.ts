import type { TransactionStatus } from "@senly/shared";

/** `RECONCILED` lives in the same enum so callers handle one exhaustive result type. */
export enum DiscrepancyKind {
	RECONCILED = "RECONCILED",
	MISSING_LOCAL = "MISSING_LOCAL",
	/** The provider has no record, or no terminal one. */
	MISSING_REMOTE = "MISSING_REMOTE",
	AMOUNT_MISMATCH = "AMOUNT_MISMATCH",
	STATE_MISMATCH = "STATE_MISMATCH",
	DUPLICATE_LOCAL = "DUPLICATE_LOCAL",
}

/** Money-unsafe cases resolve to `QUARANTINE` and are never auto-corrected. */
export enum RepairStrategy {
	NONE = "NONE",
	BACKFILL_FROM_PROVIDER = "BACKFILL_FROM_PROVIDER",
	REQUERY_STATUS = "REQUERY_STATUS",
	EXPIRE_STALE = "EXPIRE_STALE",
	/** Needs care, so never applied automatically. */
	DEDUPE = "DEDUPE",
	QUARANTINE = "QUARANTINE",
}

export interface ProviderTransactionView {
	providerReference: string;
	status: TransactionStatus;
	/** Minor units. */
	amount: number;
}

/** A `transactions` or `payment_receipts` row. */
export interface LocalTransactionView {
	id: string;
	providerReference: string | null;
	status: TransactionStatus;
	/** Minor units. */
	amount: number;
	/** Used to detect stale pending records. */
	ageMs?: number;
}

export interface ReconciliationInput {
	/** `null` when the provider has no record of it. */
	provider: ProviderTransactionView | null;
	/** More than one row means a duplicate. */
	locals: LocalTransactionView[];
	staleThresholdMs?: number;
}

export interface Discrepancy {
	kind: DiscrepancyKind;
	repair: RepairStrategy;
	/** Safe to apply automatically and idempotently. */
	autoRepairable: boolean;
	providerReference: string | null;
	localIds: string[];
	detail: string;
}
