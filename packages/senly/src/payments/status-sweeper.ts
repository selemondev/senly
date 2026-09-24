import {
	PaymentIntentStatus,
	RefundStatus,
	TransactionStatus,
} from "@senly/shared";

import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";

import type {
	NormalizedTransactionState,
	PaymentProvider,
} from "./provider-registry";

/**
 * Lost-callback recovery: converges intents stuck non-terminal past a threshold
 * using the provider's authoritative state.
 *
 * A confirmed payment is never applied here; it goes through the same idempotent
 * path a real callback uses, so both dedupe on the same keys. Only a definitive
 * failure is applied inline (a no-money CAS to FAILED).
 */

/** Intent statuses that are not yet terminal and may need a status query. */
const NON_TERMINAL_STATUSES: readonly PaymentIntentStatus[] = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.PROCESSING,
	PaymentIntentStatus.REQUIRES_ACTION,
];
const NON_TERMINAL_SET = new Set(NON_TERMINAL_STATUSES);

export interface StaleIntentCandidate {
	id: string;
	status: PaymentIntentStatus;
	providerTransactionId: string | null;
	/** When the intent last changed, in epoch ms. */
	updatedAtMs: number;
}

export interface SelectStaleOptions {
	/** Current time in epoch ms. */
	now: number;
	/** How long an intent may sit non-terminal before it is swept. */
	thresholdMs: number;
}

/**
 * Pure selection: which non-terminal intents are old enough to query and have a
 * provider reference to query by.
 */
export const selectStaleIntents = <T extends StaleIntentCandidate>(
	candidates: readonly T[],
	{ now, thresholdMs }: SelectStaleOptions,
): T[] =>
	candidates.filter(
		(candidate) =>
			NON_TERMINAL_SET.has(candidate.status) &&
			candidate.providerTransactionId !== null &&
			candidate.providerTransactionId !== "" &&
			now - candidate.updatedAtMs >= thresholdMs,
	);

export type RecoveryDecision =
	| { action: "none" }
	| { action: "recover_success" }
	| { action: "mark_failed" };

/** Pure: map an authoritative provider state to a recovery action. */
export const classifyRecovery = (
	state: NormalizedTransactionState,
): RecoveryDecision => {
	if (state.status === TransactionStatus.COMPLETED) {
		return { action: "recover_success" };
	}
	if (
		state.status === TransactionStatus.FAILED ||
		state.status === TransactionStatus.REVERSED
	) {
		return { action: "mark_failed" };
	}
	return { action: "none" };
};

export interface SweepIntentDeps {
	provider: PaymentProvider;
	internalAdapter: Pick<InternalAdapter, "updatePaymentIntentStatusIfCurrent">;
	/**
	 * Routes a provider-confirmed payment through the idempotent application path
	 * (e.g. enqueue the same payment-callback job a real callback would). Omitted
	 * in pure/unit contexts.
	 */
	onConfirmed?: (args: {
		intent: Pick<PaymentIntentResponse, "id">;
		state: NormalizedTransactionState;
	}) => Promise<void>;
	now?: () => Date;
}

export type SweepOutcome =
	| { polled: false; reason: "unsupported" | "no_reference" }
	| { polled: true; action: RecoveryDecision["action"]; transitioned: boolean };

/**
 * Query one intent's authoritative state and converge it. Idempotent: applying
 * a transition the intent already left is a no-op (compare-and-set), so the
 * sweep is safe to re-run and safe to race against a late callback.
 */
export const sweepIntent = async (
	intent: Pick<PaymentIntentResponse, "id" | "provider_transaction_id">,
	deps: SweepIntentDeps,
): Promise<SweepOutcome> => {
	if (!deps.provider.queryStatus) {
		return { polled: false, reason: "unsupported" };
	}
	if (!intent.provider_transaction_id) {
		return { polled: false, reason: "no_reference" };
	}

	const state = await deps.provider.queryStatus({
		providerTransactionId: intent.provider_transaction_id,
	});
	const decision = classifyRecovery(state);

	if (decision.action === "recover_success") {
		// Delegate money application to the idempotent callback path; never write
		// money state from the sweep directly.
		await deps.onConfirmed?.({ intent: { id: intent.id }, state });
		return { polled: true, action: "recover_success", transitioned: false };
	}

	if (decision.action === "mark_failed") {
		const updated =
			await deps.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[...NON_TERMINAL_STATUSES],
				{
					status: PaymentIntentStatus.FAILED,
					last_error: {
						code: "PROVIDER_STATUS_FAILED",
						message: "Provider status query returned a failed/reversed state.",
						timestamp: (deps.now?.() ?? new Date()).toISOString(),
					},
				},
			);
		return {
			polled: true,
			action: "mark_failed",
			transitioned: Boolean(updated),
		};
	}

	return { polled: true, action: "none", transitioned: false };
};

/** A refund leaves PROCESSING only when its async reversal Result arrives. */
export interface StaleRefundCandidate {
	id: string;
	status: RefundStatus;
	/** When the refund last changed, in epoch ms. */
	updatedAtMs: number;
}

/**
 * Pure selection: PROCESSING refunds older than the threshold. Any other status
 * is never swept.
 */
export const selectStaleRefunds = <T extends StaleRefundCandidate>(
	candidates: readonly T[],
	{ now, thresholdMs }: SelectStaleOptions,
): T[] =>
	candidates.filter(
		(candidate) =>
			candidate.status === RefundStatus.PROCESSING &&
			now - candidate.updatedAtMs >= thresholdMs,
	);

/**
 * Reconcile a stale PROCESSING refund WITHOUT terminalizing it by age: the
 * reversal may have succeeded with only its Result lost. Queries the provider and
 * marks the refund for reconciliation, leaving it PROCESSING.
 *
 * The async Transaction Status result does not auto-resolve the refund: it carries
 * the status query's conversation id, not the reversal's.
 */
export interface ReconcileStaleRefundDeps {
	/** Best-effort provider status query (Transaction Status) for the reversal. */
	queryReversalStatus: () => Promise<unknown>;
	/** Persist the reconciliation marker; `statusQueried` reflects whether the
	 * provider status query actually ran (false when it threw / was skipped). */
	markReconciliationPending: (statusQueried: boolean) => Promise<unknown>;
	logger?: {
		warn: (message: string, fields?: Record<string, unknown>) => void;
	};
}

export type StaleRefundReconcileOutcome =
	| { action: "status_query_initiated" }
	| { action: "status_query_failed" };

export const reconcileStaleRefund = async (
	refund: { id: string },
	deps: ReconcileStaleRefundDeps,
): Promise<StaleRefundReconcileOutcome> => {
	let queried = false;
	try {
		await deps.queryReversalStatus();
		queried = true;
	} catch (error) {
		deps.logger?.warn(
			"Stale refund: provider status query failed; leaving PROCESSING for reconciliation (never failed by age)",
			{
				refundId: refund.id,
				error: error instanceof Error ? error.message : String(error),
			},
		);
	}
	// Surface the refund for reconciliation regardless — never terminalize by age.
	await deps.markReconciliationPending(queried);
	if (queried) {
		deps.logger?.warn(
			"Stale refund: initiated provider status query, awaiting confirmed result (never failed by age)",
			{ refundId: refund.id },
		);
	}
	return { action: queried ? "status_query_initiated" : "status_query_failed" };
};
