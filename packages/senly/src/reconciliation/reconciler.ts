import { TransactionStatus } from "@senly/shared";

import type {
	Discrepancy,
	LocalTransactionView,
	ProviderTransactionView,
	ReconciliationInput,
} from "./discrepancy";
import { DiscrepancyKind, RepairStrategy } from "./discrepancy";

const DEFAULT_STALE_THRESHOLD_MS = 5 * 60 * 1000;

const TERMINAL_STATES = new Set<TransactionStatus>([
	TransactionStatus.COMPLETED,
	TransactionStatus.FAILED,
	TransactionStatus.REVERSED,
]);

const isTerminal = (status: TransactionStatus) => TERMINAL_STATES.has(status);

const reconciled = (
	providerReference: string | null,
	localIds: string[],
): Discrepancy => ({
	kind: DiscrepancyKind.RECONCILED,
	repair: RepairStrategy.NONE,
	autoRepairable: false,
	providerReference,
	localIds,
	detail: "Provider and local state agree.",
});

/**
 * Compare a provider's authoritative view of one reference against our local
 * record(s) and classify any drift, with a repair strategy.
 *
 * Fintech invariant: money-unsafe outcomes (amount mismatch, provider says the
 * money is gone but we recorded it as collected) are `QUARANTINE`d and never
 * auto-corrected. Only safe, idempotent convergence (back-fill a confirmed
 * payment, re-query a pending one) is `autoRepairable`.
 */
export const reconcile = (input: ReconciliationInput): Discrepancy => {
	const { provider, locals } = input;
	const staleThresholdMs = input.staleThresholdMs ?? DEFAULT_STALE_THRESHOLD_MS;
	const reference =
		provider?.providerReference ?? locals[0]?.providerReference ?? null;
	const localIds = locals.map((local) => local.id);

	// More than one local row for a single provider reference. The DB unique
	// constraint should prevent this; if it ever happens it is never auto-resolved.
	if (locals.length > 1) {
		return {
			kind: DiscrepancyKind.DUPLICATE_LOCAL,
			repair: RepairStrategy.DEDUPE,
			autoRepairable: false,
			providerReference: reference,
			localIds,
			detail: `${locals.length} local records map to one provider reference.`,
		};
	}

	const local: LocalTransactionView | null = locals[0] ?? null;

	// Neither side has a record — nothing to reconcile.
	if (!provider && !local) {
		return reconciled(reference, localIds);
	}

	// Provider has a record, we have none.
	if (provider && !local) {
		if (provider.status === TransactionStatus.COMPLETED) {
			return {
				kind: DiscrepancyKind.MISSING_LOCAL,
				repair: RepairStrategy.BACKFILL_FROM_PROVIDER,
				autoRepairable: true,
				providerReference: reference,
				localIds,
				detail: "Provider reports a completed payment with no local record.",
			};
		}
		// Provider knows of a non-completed attempt we never persisted — no money
		// moved, nothing to back-fill.
		return reconciled(reference, localIds);
	}

	// We have a record, the provider has none.
	if (!provider && local) {
		if (local.status === TransactionStatus.COMPLETED) {
			return {
				kind: DiscrepancyKind.MISSING_REMOTE,
				repair: RepairStrategy.QUARANTINE,
				autoRepairable: false,
				providerReference: reference,
				localIds,
				detail:
					"Local record is COMPLETED but the provider has no record of it.",
			};
		}
		if (!isTerminal(local.status)) {
			const stale = (local.ageMs ?? 0) >= staleThresholdMs;
			return {
				kind: DiscrepancyKind.MISSING_REMOTE,
				repair: stale ? RepairStrategy.REQUERY_STATUS : RepairStrategy.NONE,
				autoRepairable: stale,
				providerReference: reference,
				localIds,
				detail: stale
					? "Pending local record past the stale window; re-query provider."
					: "Pending local record still within the stale window.",
			};
		}
		// Local FAILED/REVERSED with no provider record — consistent.
		return reconciled(reference, localIds);
	}

	// Both sides have a record (provider and local are both defined here).
	const remote = provider as ProviderTransactionView;
	const localRecord = local as LocalTransactionView;

	if (remote.amount !== localRecord.amount) {
		return {
			kind: DiscrepancyKind.AMOUNT_MISMATCH,
			repair: RepairStrategy.QUARANTINE,
			autoRepairable: false,
			providerReference: reference,
			localIds,
			detail: `Amount mismatch: provider ${remote.amount} vs local ${localRecord.amount}.`,
		};
	}

	if (remote.status === localRecord.status) {
		return reconciled(reference, localIds);
	}

	// States disagree. Provider is authoritative for convergence, but only safe
	// directions auto-repair.
	if (
		remote.status === TransactionStatus.COMPLETED &&
		!isTerminal(localRecord.status)
	) {
		return {
			kind: DiscrepancyKind.STATE_MISMATCH,
			repair: RepairStrategy.BACKFILL_FROM_PROVIDER,
			autoRepairable: true,
			providerReference: reference,
			localIds,
			detail: "Provider COMPLETED; local pending. Apply the confirmed payment.",
		};
	}

	// Any disagreement where local already reached a terminal state (e.g. local
	// COMPLETED but provider FAILED/REVERSED) is money-unsafe — quarantine it.
	return {
		kind: DiscrepancyKind.STATE_MISMATCH,
		repair: RepairStrategy.QUARANTINE,
		autoRepairable: false,
		providerReference: reference,
		localIds,
		detail: `State mismatch: provider ${remote.status} vs local ${localRecord.status}.`,
	};
};

/** Whether a reconciliation outcome represents real drift (not `RECONCILED`). */
export const isDiscrepancy = (result: Discrepancy): boolean =>
	result.kind !== DiscrepancyKind.RECONCILED;
