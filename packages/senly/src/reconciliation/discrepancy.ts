import type { TransactionStatus } from "@senly/shared";

/** `RECONCILED` lives in the same enum so callers handle one exhaustive result type. */
export enum DiscrepancyKind {
	RECONCILED = "RECONCILED",
	MISSING_LOCAL = "MISSING_LOCAL",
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

export interface LocalTransactionView {
	id: string;
	providerReference: string | null;
	status: TransactionStatus;
	/** Minor units. */
	amount: number;
	ageMs?: number;
}

export interface ReconciliationInput {
	provider: ProviderTransactionView | null;
	locals: LocalTransactionView[];
	staleThresholdMs?: number;
}

export interface Discrepancy {
	kind: DiscrepancyKind;
	repair: RepairStrategy;
	autoRepairable: boolean;
	providerReference: string | null;
	localIds: string[];
	detail: string;
}
