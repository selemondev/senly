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

/** Money-unsafe drift is quarantined, never auto-corrected; only idempotent convergence is `autoRepairable`. */
export const reconcile = (input: ReconciliationInput): Discrepancy => {
	const { provider, locals } = input;
	const staleThresholdMs = input.staleThresholdMs ?? DEFAULT_STALE_THRESHOLD_MS;
	const reference =
		provider?.providerReference ?? locals[0]?.providerReference ?? null;
	const localIds = locals.map((local) => local.id);

	// The DB unique should prevent this, so it is never auto-resolved.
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

	if (!provider && !local) {
		return reconciled(reference, localIds);
	}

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
		// A non-completed attempt we never persisted moved no money.
		return reconciled(reference, localIds);
	}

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
		// Local FAILED/REVERSED with no provider record is consistent.
		return reconciled(reference, localIds);
	}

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

	// The provider is authoritative, but only safe directions auto-repair.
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

	// Local is already terminal but the provider disagrees (e.g. local COMPLETED, provider FAILED): money-unsafe.
	return {
		kind: DiscrepancyKind.STATE_MISMATCH,
		repair: RepairStrategy.QUARANTINE,
		autoRepairable: false,
		providerReference: reference,
		localIds,
		detail: `State mismatch: provider ${remote.status} vs local ${localRecord.status}.`,
	};
};

export const isDiscrepancy = (result: Discrepancy): boolean =>
	result.kind !== DiscrepancyKind.RECONCILED;
